using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Management;
using System.Net;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

internal static class SuperMegaPumpLauncher
{
    private const int ViteDevPort = 5197;
    private const int StartupWatchTimeoutMs = 180000;
    private const int InFlightLaunchGraceSeconds = 180;
    private const int RelaunchMutexWaitMs = 30000;
    private const int AF_INET = 2;
    private const int AF_INET6 = 23;
    private const int TCP_TABLE_OWNER_PID_LISTENER = 3;
    private const int SW_RESTORE = 9;

    [DllImport("iphlpapi.dll", SetLastError = true)]
    private static extern uint GetExtendedTcpTable(
        IntPtr pTcpTable,
        ref int dwOutBufLen,
        bool sort,
        int ipVersion,
        int tblClass,
        uint reserved
    );

    [DllImport("user32.dll")]
    private static extern bool AllowSetForegroundWindow(int dwProcessId);

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hWnd);

    private sealed class DesktopState
    {
        public int Pid;
        public int ParentPid;
        public int ControlPort;
        public string Token;
        public long StartedAt;
    }

    private sealed class ProcNode
    {
        public int Pid;
        public int ParentPid;
        public string Name;
        public string CommandLine;
        public DateTime? CreatedUtc;
    }

    [STAThread]
    private static int Main(string[] args)
    {
        try
        {
            int delayMs = 0;
            bool isRelaunch = false;
            bool forceRestart = false;
            int waitPid = 0;

            if (args != null)
            {
                for (int i = 0; i < args.Length; i++)
                {
                    string a = args[i];
                    if (string.Equals(a, "--delay", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                    {
                        int parsed;
                        if (int.TryParse(args[i + 1], out parsed) && parsed > 0 && parsed <= 15000)
                        {
                            delayMs = parsed;
                        }
                        i++;
                    }
                    else if (string.Equals(a, "--wait-pid", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                    {
                        int parsed;
                        if (int.TryParse(args[i + 1], out parsed) && parsed > 0)
                        {
                            waitPid = parsed;
                        }
                        i++;
                    }
                    else if (string.Equals(a, "--relaunch", StringComparison.OrdinalIgnoreCase))
                    {
                        isRelaunch = true;
                    }
                    else if (string.Equals(a, "--force-restart", StringComparison.OrdinalIgnoreCase))
                    {
                        forceRestart = true;
                    }
                }
            }

            if (delayMs > 0)
            {
                Thread.Sleep(delayMs);
            }

            string exeDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd(
                Path.DirectorySeparatorChar,
                Path.AltDirectorySeparatorChar
            );
            string projectRoot = FindProjectRoot(exeDir);
            if (projectRoot == null)
            {
                MessageBox.Show(
                    "Could not find Super Mega Pump package.json near:\n" + exeDir +
                    "\n\nPlace SuperMegaPump.exe in the Super Mega Pump project root folder.",
                    "Super Mega Pump",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                return 1;
            }

            string pumpHome = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                ".super-mega-pump"
            );
            Directory.CreateDirectory(pumpHome);
            string desktopStatePath = Path.Combine(pumpHome, "desktop.json");

            // Fast path: if this is a normal launch (not --relaunch / --force-restart),
            // focus an already-running healthy Super Mega Pump instance immediately without
            // waiting on the startup mutex or spawning a second Electron Forge server.
            if (!isRelaunch && !forceRestart)
            {
                if (TryFocusRunningInstance(projectRoot, desktopStatePath))
                {
                    return 0;
                }
            }

            // Serialize all launches for this project root with a named mutex so two overlapping
            // launches can never race through Electron Forge's preStart (which deletes .vite/
            // before checking port 5197, wiping preload.js out from under the first instance).
            string mutexName = BuildLaunchMutexName(projectRoot);
            Mutex startupMutex = null;
            bool ownsMutex = false;
            try
            {
                startupMutex = new Mutex(false, mutexName);
                int mutexWaitMs = (!isRelaunch && !forceRestart) ? StartupWatchTimeoutMs : RelaunchMutexWaitMs;
                Stopwatch mutexSw = Stopwatch.StartNew();

                while (!ownsMutex)
                {
                    try
                    {
                        ownsMutex = startupMutex.WaitOne(250);
                    }
                    catch (AbandonedMutexException)
                    {
                        // Previous launcher exited abnormally; we now hold the mutex.
                        ownsMutex = true;
                    }

                    if (ownsMutex) break;

                    // While waiting for an in-progress launch to finish, check if the window
                    // just came up healthy so we can focus it immediately.
                    if (!isRelaunch && !forceRestart && TryFocusRunningInstance(projectRoot, desktopStatePath))
                    {
                        return 0;
                    }

                    if (mutexSw.ElapsedMilliseconds >= mutexWaitMs)
                    {
                        if (!isRelaunch && !forceRestart)
                        {
                            TryFocusRunningInstance(projectRoot, desktopStatePath);
                            return 0;
                        }
                        break;
                    }
                }

                // Re-check after acquiring the mutex: another launcher may have just finished
                // starting the app, or an electron-forge start (e.g. from `pnpm dev` or a
                // previously killed launcher) may still be building Vite bundles in the background.
                if (!isRelaunch && !forceRestart)
                {
                    if (TryFocusRunningInstance(projectRoot, desktopStatePath))
                    {
                        return 0;
                    }

                    if (WaitForInFlightLaunchIfAny(projectRoot, desktopStatePath))
                    {
                        return 0;
                    }
                }

                string privateNodeDir = Path.Combine(projectRoot, ".smp", "node");
                bool hasPrivateNode = File.Exists(Path.Combine(privateNodeDir, "node.exe"));
                string pnpmCmd = FindPnpm(hasPrivateNode ? privateNodeDir : null);
                if (pnpmCmd == null)
                {
                    MessageBox.Show(
                        "Could not find pnpm in PATH.\n\nPlease install Node.js and pnpm (or run installer\\install-windows.bat).",
                        "Super Mega Pump",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                    return 1;
                }

                RotateOldLogs(pumpHome);
                string logPath = Path.Combine(
                    pumpHome,
                    "launcher-" + DateTime.Now.ToString("yyyyMMdd-HHmmss-fff") + ".log"
                );

                AppendLauncherLog(logPath, "Starting Super Mega Pump launcher (relaunch=" + isRelaunch + ", forceRestart=" + forceRestart + ", waitPid=" + waitPid + ", ownsMutex=" + ownsMutex + ")");

                // On --relaunch, wait gracefully for the old Electron process and port 5197 to clear.
                if (isRelaunch)
                {
                    WaitForCleanShutdown(waitPid, 5500, logPath);
                }

                // Pre-flight check: if port 5197 is still occupied or a stale/hung SMP Electron/Forge
                // process is left behind, clean up the stale Electron/Forge process tree
                // (strictly preserving pump-daemon and its active AI sessions).
                string conflictError;
                if (!EnsurePortAndStaleProcessesCleared(projectRoot, desktopStatePath, waitPid, logPath, out conflictError))
                {
                    AppendLauncherLog(logPath, "Aborting launch: " + conflictError);
                    MessageBox.Show(
                        conflictError + "\n\nLog file:\n" + logPath,
                        "Super Mega Pump",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                    return 1;
                }

                long launchStartUnixMs = GetUnixTimeMs();

                var psi = new ProcessStartInfo
                {
                    FileName = Environment.GetEnvironmentVariable("ComSpec") ?? "cmd.exe",
                    Arguments = "/c \"\"" + pnpmCmd + "\" --filter @pump/desktop start >> \"" + logPath + "\" 2>&1\"",
                    WorkingDirectory = projectRoot,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    WindowStyle = ProcessWindowStyle.Hidden,
                };

                // A private Node 22 (installed by the installer when the system Node is unsupported or
                // missing) goes first in PATH for Super Mega Pump only; the user's own Node is untouched.
                if (hasPrivateNode)
                {
                    string curPath = psi.EnvironmentVariables["PATH"] ?? string.Empty;
                    psi.EnvironmentVariables["PATH"] = privateNodeDir + Path.PathSeparator + curPath;
                }

                // Strip inherited npm/pnpm lifecycle vars so pnpm always resolves the workspace root
                var keysToRemove = new List<string>();
                foreach (System.Collections.DictionaryEntry entry in psi.EnvironmentVariables)
                {
                    string k = entry.Key as string;
                    if (k != null && (k.Equals("INIT_CWD", StringComparison.OrdinalIgnoreCase) ||
                                      k.StartsWith("npm_", StringComparison.OrdinalIgnoreCase) ||
                                      k.StartsWith("PNPM_", StringComparison.OrdinalIgnoreCase)))
                    {
                        keysToRemove.Add(k);
                    }
                }
                foreach (string k in keysToRemove)
                {
                    psi.EnvironmentVariables.Remove(k);
                }

                Process cmdProc = Process.Start(psi);
                if (cmdProc == null)
                {
                    MessageBox.Show(
                        "Failed to start Super Mega Pump launcher process.",
                        "Super Mega Pump",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                    return 1;
                }

                // Hold the startup mutex until Electron writes a healthy desktop.json (normally ~6s,
                // or longer under heavy CPU/disk contention) or the launch process exits with an error.
                // This prevents a second launch from starting electron-forge while Vite is still building.
                Stopwatch watch = Stopwatch.StartNew();
                while (watch.ElapsedMilliseconds < StartupWatchTimeoutMs)
                {
                    if (cmdProc.HasExited)
                    {
                        if (cmdProc.ExitCode != 0)
                        {
                            string tail = ReadCleanLogTail(logPath, 22);
                            MessageBox.Show(
                                "Super Mega Pump failed to launch (exit code " + cmdProc.ExitCode + ").\n\n" +
                                tail + "\n\nFull log:\n" + logPath,
                                "Super Mega Pump",
                                MessageBoxButtons.OK,
                                MessageBoxIcon.Error
                            );
                            return cmdProc.ExitCode;
                        }
                        return 0;
                    }

                    DesktopState freshState = ReadDesktopState(desktopStatePath);
                    if (freshState != null && freshState.StartedAt >= launchStartUnixMs - 1500 &&
                        freshState.ControlPort > 0 && IsDesktopHealthOk(freshState.ControlPort))
                    {
                        return 0;
                    }

                    Thread.Sleep(250);
                }

                AppendLauncherLog(logPath, "Startup watch reached " + StartupWatchTimeoutMs + "ms before desktop.json reported healthy; releasing launch mutex");
                return 0;
            }
            finally
            {
                if (startupMutex != null)
                {
                    if (ownsMutex)
                    {
                        try { startupMutex.ReleaseMutex(); } catch { }
                    }
                    try { startupMutex.Dispose(); } catch { }
                }
            }
        }
        catch (Exception ex)
        {
            MessageBox.Show(
                "Failed to launch Super Mega Pump:\n\n" + ex.Message,
                "Super Mega Pump",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error
            );
            return 1;
        }
    }

    private static void RotateOldLogs(string pumpHome)
    {
        try
        {
            string[] oldLogs = Directory.GetFiles(pumpHome, "launcher-*.log");
            Array.Sort(oldLogs, StringComparer.OrdinalIgnoreCase);
            for (int i = 0; i < oldLogs.Length - 9; i++)
            {
                try { File.Delete(oldLogs[i]); } catch { }
            }
        }
        catch { }
    }

    private static void AppendLauncherLog(string logPath, string message)
    {
        try
        {
            string line = "[" + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff") + "] [launcher] " + message + Environment.NewLine;
            File.AppendAllText(logPath, line, Encoding.UTF8);
        }
        catch { }
    }

    private static long GetUnixTimeMs()
    {
        DateTime epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        return (long)(DateTime.UtcNow - epoch).TotalMilliseconds;
    }

    private static bool IsProcessAlive(int pid)
    {
        if (pid <= 0) return false;
        try
        {
            using (Process p = Process.GetProcessById(pid))
            {
                return !p.HasExited;
            }
        }
        catch
        {
            return false;
        }
    }

    private static DesktopState ReadDesktopState(string statePath)
    {
        try
        {
            if (!File.Exists(statePath)) return null;
            string raw = File.ReadAllText(statePath, Encoding.UTF8);
            var state = new DesktopState();
            state.Pid = ExtractJsonInt(raw, "pid");
            state.ParentPid = ExtractJsonInt(raw, "parentPid");
            state.ControlPort = ExtractJsonInt(raw, "controlPort");
            state.StartedAt = ExtractJsonLong(raw, "startedAt");
            state.Token = ExtractJsonString(raw, "token");
            return state;
        }
        catch
        {
            return null;
        }
    }

    private static int ExtractJsonInt(string json, string key)
    {
        Match m = Regex.Match(json, "\"" + Regex.Escape(key) + "\"\\s*:\\s*(-?\\d+)");
        int v;
        if (m.Success && int.TryParse(m.Groups[1].Value, out v)) return v;
        return 0;
    }

    private static long ExtractJsonLong(string json, string key)
    {
        Match m = Regex.Match(json, "\"" + Regex.Escape(key) + "\"\\s*:\\s*(-?\\d+)");
        long v;
        if (m.Success && long.TryParse(m.Groups[1].Value, out v)) return v;
        return 0;
    }

    private static string ExtractJsonString(string json, string key)
    {
        Match m = Regex.Match(json, "\"" + Regex.Escape(key) + "\"\\s*:\\s*\"([^\"]*)\"");
        return m.Success ? m.Groups[1].Value : null;
    }

    private static bool TryFocusViaControlEndpoint(DesktopState state)
    {
        try
        {
            try { AllowSetForegroundWindow(state.Pid); } catch { }

            HttpWebRequest req = (HttpWebRequest)WebRequest.Create(
                "http://127.0.0.1:" + state.ControlPort + "/focus"
            );
            req.Method = "POST";
            req.Timeout = 1800;
            req.ReadWriteTimeout = 1800;
            req.ContentLength = 0;
            req.Headers["Authorization"] = "Bearer " + state.Token;

            using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
            {
                return resp.StatusCode == HttpStatusCode.OK;
            }
        }
        catch
        {
            return false;
        }
    }

    private static bool IsDesktopHealthOk(int controlPort)
    {
        try
        {
            HttpWebRequest req = (HttpWebRequest)WebRequest.Create(
                "http://127.0.0.1:" + controlPort + "/health"
            );
            req.Method = "GET";
            req.Timeout = 800;
            req.ReadWriteTimeout = 800;
            using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
            {
                return resp.StatusCode == HttpStatusCode.OK;
            }
        }
        catch
        {
            return false;
        }
    }

    private static string BuildLaunchMutexName(string projectRoot)
    {
        string normalized = Path.GetFullPath(projectRoot)
            .TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)
            .ToLowerInvariant();
        using (SHA256 sha = SHA256.Create())
        {
            byte[] hash = sha.ComputeHash(Encoding.UTF8.GetBytes(normalized));
            var sb = new StringBuilder("Local\\SuperMegaPump.Launcher.");
            for (int i = 0; i < 8 && i < hash.Length; i++)
            {
                sb.Append(hash[i].ToString("x2"));
            }
            return sb.ToString();
        }
    }

    private static bool TryFocusRunningInstance(string projectRoot, string desktopStatePath)
    {
        DesktopState state = ReadDesktopState(desktopStatePath);
        if (state != null && state.Pid > 0 && IsProcessAlive(state.Pid) &&
            state.ControlPort > 0 && !string.IsNullOrEmpty(state.Token))
        {
            if (TryFocusViaControlEndpoint(state))
            {
                return true;
            }
        }

        // Legacy fallback: handle a healthy Electron instance started before desktop.json
        // existed, as long as it has an actual visible window handle.
        return TryFocusLegacyHealthyWindow(projectRoot);
    }

    private static bool WaitForInFlightLaunchIfAny(string projectRoot, string desktopStatePath)
    {
        Dictionary<int, ProcNode> procs = QueryProcesses();
        HashSet<int> protectedPids = CollectSelfAndAncestors(Process.GetCurrentProcess().Id, procs);
        List<ProcNode> inFlight = FindRecentInFlightDesktopLaunches(projectRoot, procs, protectedPids);
        if (inFlight.Count == 0)
        {
            return false;
        }

        Stopwatch sw = Stopwatch.StartNew();
        while (sw.ElapsedMilliseconds < StartupWatchTimeoutMs)
        {
            if (TryFocusRunningInstance(projectRoot, desktopStatePath))
            {
                return true;
            }

            // Check if at least one of the tracked in-flight launch processes is still alive
            // and within the startup grace window.
            DateTime nowUtc = DateTime.UtcNow;
            bool anyStillInFlight = false;
            foreach (ProcNode node in inFlight)
            {
                if (!IsProcessAlive(node.Pid)) continue;
                if (node.CreatedUtc.HasValue &&
                    (nowUtc - node.CreatedUtc.Value).TotalSeconds > InFlightLaunchGraceSeconds)
                {
                    continue;
                }
                anyStillInFlight = true;
                break;
            }

            if (!anyStillInFlight)
            {
                // Previous in-flight launch either exited (failed) or exceeded grace window (hung).
                // One final check in case it finished right as its wrapper exited.
                return TryFocusRunningInstance(projectRoot, desktopStatePath);
            }

            Thread.Sleep(250);
        }

        return TryFocusRunningInstance(projectRoot, desktopStatePath);
    }

    private static List<ProcNode> FindRecentInFlightDesktopLaunches(
        string projectRoot,
        Dictionary<int, ProcNode> procs,
        HashSet<int> protectedPids
    )
    {
        var matches = new List<ProcNode>();
        DateTime nowUtc = DateTime.UtcNow;
        foreach (ProcNode node in procs.Values)
        {
            if (protectedPids.Contains(node.Pid)) continue;
            if (!IsSmpDesktopLaunchProcess(node, procs, projectRoot)) continue;
            if (node.CreatedUtc.HasValue &&
                (nowUtc - node.CreatedUtc.Value).TotalSeconds <= InFlightLaunchGraceSeconds)
            {
                matches.Add(node);
            }
        }
        return matches;
    }

    private static HashSet<int> CollectSelfAndAncestors(int startPid, Dictionary<int, ProcNode> procs)
    {
        var set = new HashSet<int>();
        int curr = startPid;
        for (int depth = 0; depth < 16 && curr > 0; depth++)
        {
            if (!set.Add(curr)) break;
            ProcNode node;
            if (!procs.TryGetValue(curr, out node)) break;
            if (node.ParentPid <= 0 || node.ParentPid == curr) break;
            curr = node.ParentPid;
        }
        return set;
    }

    private static bool IsSmpDesktopLaunchProcess(
        ProcNode node,
        Dictionary<int, ProcNode> procs,
        string projectRoot
    )
    {
        if (node == null || IsDaemonProcess(node)) return false;
        string name = (node.Name ?? string.Empty).ToLowerInvariant();
        string cmd = node.CommandLine ?? string.Empty;
        if (string.IsNullOrEmpty(cmd)) return false;

        if (name == "node.exe")
        {
            bool isForge = cmd.IndexOf("electron-forge", StringComparison.OrdinalIgnoreCase) >= 0;
            if (isForge && IsSmpProjectProcess(node, projectRoot)) return true;
            if (cmd.IndexOf("@pump/desktop", StringComparison.OrdinalIgnoreCase) >= 0 &&
                cmd.IndexOf("start", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                return true;
            }
            return false;
        }

        if (name == "pnpm.exe" || name == "cmd.exe")
        {
            if (cmd.IndexOf("@pump/desktop", StringComparison.OrdinalIgnoreCase) >= 0 &&
                cmd.IndexOf("start", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                return true;
            }
            if (cmd.IndexOf("electron-forge", StringComparison.OrdinalIgnoreCase) >= 0 &&
                cmd.IndexOf("start", StringComparison.OrdinalIgnoreCase) >= 0 &&
                BelongsToSmpDesktopTree(node.Pid, procs, projectRoot))
            {
                return true;
            }
            return false;
        }

        if (name == "electron.exe")
        {
            return IsSmpProjectProcess(node, projectRoot) &&
                   cmd.IndexOf("--type=", StringComparison.OrdinalIgnoreCase) < 0;
        }

        return false;
    }

    private static bool TryFocusLegacyHealthyWindow(string projectRoot)
    {
        try
        {
            List<int> portPids = GetTcpListeningPids(ViteDevPort);
            if (portPids.Count == 0) return false;

            Dictionary<int, ProcNode> procs = QueryProcesses();
            foreach (ProcNode node in procs.Values)
            {
                if (!string.Equals(node.Name, "electron.exe", StringComparison.OrdinalIgnoreCase)) continue;
                if (!IsSmpProjectProcess(node, projectRoot)) continue;
                if (node.CommandLine != null && node.CommandLine.IndexOf("--type=", StringComparison.OrdinalIgnoreCase) >= 0) continue;

                try
                {
                    using (Process p = Process.GetProcessById(node.Pid))
                    {
                        IntPtr hwnd = p.MainWindowHandle;
                        if (hwnd != IntPtr.Zero && IsWindowVisible(hwnd))
                        {
                            if (IsIconic(hwnd))
                            {
                                ShowWindowAsync(hwnd, SW_RESTORE);
                            }
                            SetForegroundWindow(hwnd);
                            return true;
                        }
                    }
                }
                catch { }
            }
        }
        catch { }

        return false;
    }

    private static void WaitForCleanShutdown(int waitPid, int timeoutMs, string logPath)
    {
        Stopwatch sw = Stopwatch.StartNew();
        while (sw.ElapsedMilliseconds < timeoutMs)
        {
            bool pidGone = waitPid <= 0 || !IsProcessAlive(waitPid);
            bool portFree = GetTcpListeningPids(ViteDevPort).Count == 0;
            if (pidGone && portFree)
            {
                AppendLauncherLog(logPath, "Previous instance exited cleanly in " + sw.ElapsedMilliseconds + "ms");
                return;
            }
            Thread.Sleep(150);
        }
        AppendLauncherLog(logPath, "Previous instance did not fully release port " + ViteDevPort + " within " + timeoutMs + "ms; checking for stale processes");
    }

    private static bool EnsurePortAndStaleProcessesCleared(
        string projectRoot,
        string desktopStatePath,
        int waitPid,
        string logPath,
        out string conflictError
    )
    {
        conflictError = null;
        List<int> portPids = GetTcpListeningPids(ViteDevPort);
        DesktopState staleState = ReadDesktopState(desktopStatePath);

        bool hasStaleDesktopPid = staleState != null && staleState.Pid > 0 && IsProcessAlive(staleState.Pid);
        bool hasWaitPidAlive = waitPid > 0 && IsProcessAlive(waitPid);

        Dictionary<int, ProcNode> procs = QueryProcesses();
        HashSet<int> protectedPids = CollectSelfAndAncestors(Process.GetCurrentProcess().Id, procs);
        var seedPids = new HashSet<int>();

        foreach (int listenerPid in portPids)
        {
            if (BelongsToSmpDesktopTree(listenerPid, procs, projectRoot))
            {
                seedPids.Add(listenerPid);
            }
            else
            {
                ProcNode other;
                string procName = procs.TryGetValue(listenerPid, out other) ? other.Name : "unknown";
                conflictError =
                    "Port " + ViteDevPort + " is in use by another application (" + procName + ", PID " + listenerPid + ").\n" +
                    "Close that application and try launching Super Mega Pump again.";
                return false;
            }
        }

        if (hasStaleDesktopPid && BelongsToSmpDesktopTree(staleState.Pid, procs, projectRoot))
        {
            seedPids.Add(staleState.Pid);
        }

        if (hasWaitPidAlive && BelongsToSmpDesktopTree(waitPid, procs, projectRoot))
        {
            seedPids.Add(waitPid);
        }

        // Also catch any orphaned headless SMP electron.exe or leftover electron-forge/pnpm
        // launch processes from this workspace (even if port 5197 wasn't bound yet).
        foreach (ProcNode node in procs.Values)
        {
            if (protectedPids.Contains(node.Pid)) continue;
            if (IsSmpDesktopLaunchProcess(node, procs, projectRoot))
            {
                seedPids.Add(node.Pid);
            }
        }

        if (portPids.Count == 0 && !hasStaleDesktopPid && !hasWaitPidAlive && seedPids.Count == 0)
        {
            return true;
        }

        if (seedPids.Count == 0)
        {
            return true;
        }

        HashSet<int> toKill = CollectSafeDesktopProcessTree(seedPids, procs, projectRoot, protectedPids);

        if (toKill.Count > 0)
        {
            var pidList = new List<int>(toKill);
            pidList.Sort();
            AppendLauncherLog(logPath, "Cleaning up stale Super Mega Pump Electron/Forge process tree (preserving pump-daemon): PIDs=" + string.Join(",", pidList.ConvertAll(delegate(int id) { return id.ToString(); }).ToArray()));

            foreach (int pid in pidList)
            {
                try
                {
                    using (Process p = Process.GetProcessById(pid))
                    {
                        if (!p.HasExited)
                        {
                            p.Kill();
                        }
                    }
                }
                catch { }
            }
        }

        try
        {
            if (File.Exists(desktopStatePath))
            {
                File.Delete(desktopStatePath);
            }
        }
        catch { }

        Stopwatch sw = Stopwatch.StartNew();
        while (sw.ElapsedMilliseconds < 5000)
        {
            bool portFree = GetTcpListeningPids(ViteDevPort).Count == 0;
            bool allKilledDead = true;
            foreach (int pid in toKill)
            {
                if (IsProcessAlive(pid))
                {
                    allKilledDead = false;
                    break;
                }
            }
            if (portFree && allKilledDead)
            {
                AppendLauncherLog(logPath, "Port " + ViteDevPort + " and stale processes released after " + sw.ElapsedMilliseconds + "ms");
                return true;
            }
            Thread.Sleep(150);
        }

        List<int> remaining = GetTcpListeningPids(ViteDevPort);
        if (remaining.Count == 0)
        {
            AppendLauncherLog(logPath, "Port " + ViteDevPort + " is free (some terminated child processes took >5000ms to exit)");
            return true;
        }

        conflictError =
            "Port " + ViteDevPort + " is still occupied after cleanup (PIDs: " +
            string.Join(", ", remaining.ConvertAll(delegate(int id) { return id.ToString(); }).ToArray()) + ").";
        return false;
    }

    private static bool IsDaemonProcess(ProcNode node)
    {
        if (node == null || string.IsNullOrEmpty(node.CommandLine)) return false;
        string cmd = node.CommandLine;
        return cmd.IndexOf("daemon\\cli.js", StringComparison.OrdinalIgnoreCase) >= 0 ||
               cmd.IndexOf("daemon/cli.js", StringComparison.OrdinalIgnoreCase) >= 0 ||
               cmd.IndexOf("pump-daemon", StringComparison.OrdinalIgnoreCase) >= 0;
    }

    private static bool IsSmpProjectProcess(ProcNode node, string projectRoot)
    {
        if (node == null || IsDaemonProcess(node)) return false;
        string cmd = node.CommandLine ?? string.Empty;
        if (string.IsNullOrEmpty(cmd)) return false;

        string normalizedRoot = projectRoot.Replace('/', '\\');
        if (cmd.IndexOf(normalizedRoot, StringComparison.OrdinalIgnoreCase) >= 0) return true;
        if (cmd.IndexOf(projectRoot.Replace('\\', '/'), StringComparison.OrdinalIgnoreCase) >= 0) return true;
        if (cmd.IndexOf("@pump/desktop", StringComparison.OrdinalIgnoreCase) >= 0) return true;
        if (cmd.IndexOf("electron-forge", StringComparison.OrdinalIgnoreCase) >= 0 &&
            cmd.IndexOf("super-mega-pump", StringComparison.OrdinalIgnoreCase) >= 0) return true;
        return false;
    }

    private static bool BelongsToSmpDesktopTree(int pid, Dictionary<int, ProcNode> procs, string projectRoot)
    {
        int curr = pid;
        for (int depth = 0; depth < 8; depth++)
        {
            ProcNode node;
            if (!procs.TryGetValue(curr, out node)) break;
            if (IsDaemonProcess(node)) return false;
            if (IsSmpProjectProcess(node, projectRoot)) return true;
            if (node.ParentPid <= 0 || node.ParentPid == curr) break;
            curr = node.ParentPid;
        }
        return false;
    }

    private static HashSet<int> CollectSafeDesktopProcessTree(
        HashSet<int> seedPids,
        Dictionary<int, ProcNode> procs,
        string projectRoot,
        HashSet<int> protectedPids
    )
    {
        // Build parent -> children adjacency map
        var childrenMap = new Dictionary<int, List<int>>();
        foreach (ProcNode node in procs.Values)
        {
            List<int> list;
            if (!childrenMap.TryGetValue(node.ParentPid, out list))
            {
                list = new List<int>();
                childrenMap[node.ParentPid] = list;
            }
            list.Add(node.Pid);
        }

        // Climb from each seed up to the highest ancestor that is still part of the SMP launch chain
        var roots = new HashSet<int>();
        foreach (int seed in seedPids)
        {
            if (protectedPids.Contains(seed)) continue;
            int top = seed;
            for (int depth = 0; depth < 8; depth++)
            {
                ProcNode curr;
                if (!procs.TryGetValue(top, out curr)) break;
                if (curr.ParentPid <= 0 || curr.ParentPid == top) break;
                if (protectedPids.Contains(curr.ParentPid)) break;

                ProcNode parent;
                if (!procs.TryGetValue(curr.ParentPid, out parent)) break;
                if (IsDaemonProcess(parent)) break;
                if (!IsSmpLaunchChainAncestor(parent, projectRoot)) break;
                top = parent.Pid;
            }
            roots.Add(top);
        }

        // BFS downward from each root, explicitly skipping pump-daemon and all of its descendants
        var result = new HashSet<int>();
        var queue = new Queue<int>();
        foreach (int r in roots)
        {
            queue.Enqueue(r);
        }

        while (queue.Count > 0)
        {
            int pid = queue.Dequeue();
            if (result.Contains(pid) || protectedPids.Contains(pid)) continue;

            ProcNode node;
            if (procs.TryGetValue(pid, out node) && IsDaemonProcess(node))
            {
                // Preserve detached pump-daemon and any active AI CLI child processes under it!
                continue;
            }

            result.Add(pid);
            List<int> kids;
            if (childrenMap.TryGetValue(pid, out kids))
            {
                foreach (int kid in kids)
                {
                    if (!result.Contains(kid) && !protectedPids.Contains(kid))
                    {
                        queue.Enqueue(kid);
                    }
                }
            }
        }

        return result;
    }

    private static bool IsSmpLaunchChainAncestor(ProcNode node, string projectRoot)
    {
        if (node == null || IsDaemonProcess(node)) return false;
        string name = (node.Name ?? string.Empty).ToLowerInvariant();
        if (name != "cmd.exe" && name != "pnpm.exe" && name != "node.exe" && name != "electron.exe")
        {
            return false;
        }
        string cmd = node.CommandLine ?? string.Empty;
        if (IsSmpProjectProcess(node, projectRoot)) return true;
        if (cmd.IndexOf("electron-forge", StringComparison.OrdinalIgnoreCase) >= 0) return true;
        if (cmd.IndexOf("@pump/desktop", StringComparison.OrdinalIgnoreCase) >= 0) return true;
        return false;
    }

    private static Dictionary<int, ProcNode> QueryProcesses()
    {
        var map = new Dictionary<int, ProcNode>();
        try
        {
            using (var searcher = new ManagementObjectSearcher(
                "SELECT ProcessId, ParentProcessId, Name, CommandLine, CreationDate FROM Win32_Process"))
            using (ManagementObjectCollection results = searcher.Get())
            {
                foreach (ManagementBaseObject obj in results)
                {
                    try
                    {
                        int pid = Convert.ToInt32(obj["ProcessId"]);
                        int ppid = Convert.ToInt32(obj["ParentProcessId"]);
                        string name = obj["Name"] as string ?? string.Empty;
                        string cmd = obj["CommandLine"] as string ?? string.Empty;
                        DateTime? createdUtc = null;
                        string rawCreated = obj["CreationDate"] as string;
                        if (!string.IsNullOrEmpty(rawCreated))
                        {
                            try
                            {
                                createdUtc = ManagementDateTimeConverter.ToDateTime(rawCreated).ToUniversalTime();
                            }
                            catch { }
                        }
                        map[pid] = new ProcNode
                        {
                            Pid = pid,
                            ParentPid = ppid,
                            Name = name,
                            CommandLine = cmd,
                            CreatedUtc = createdUtc,
                        };
                    }
                    catch { }
                    finally
                    {
                        obj.Dispose();
                    }
                }
            }
        }
        catch { }
        return map;
    }

    private static List<int> GetTcpListeningPids(int targetPort)
    {
        var pids = new HashSet<int>();
        CollectTcpListeningPids(AF_INET, targetPort, pids);
        CollectTcpListeningPids(AF_INET6, targetPort, pids);
        return new List<int>(pids);
    }

    private static void CollectTcpListeningPids(int ipVersion, int targetPort, HashSet<int> pids)
    {
        int bufSize = 0;
        GetExtendedTcpTable(IntPtr.Zero, ref bufSize, false, ipVersion, TCP_TABLE_OWNER_PID_LISTENER, 0);
        if (bufSize <= 0) return;

        IntPtr ptr = Marshal.AllocHGlobal(bufSize);
        try
        {
            uint ret = GetExtendedTcpTable(ptr, ref bufSize, false, ipVersion, TCP_TABLE_OWNER_PID_LISTENER, 0);
            if (ret != 0) return;

            int rowCount = Marshal.ReadInt32(ptr, 0);
            int rowSize = (ipVersion == AF_INET) ? 24 : 56;
            int portOffset = (ipVersion == AF_INET) ? 8 : 20;
            int pidOffset = (ipVersion == AF_INET) ? 20 : 52;

            for (int i = 0; i < rowCount; i++)
            {
                int baseOff = 4 + (i * rowSize);
                if (baseOff + rowSize > bufSize) break;
                int rawPort = Marshal.ReadInt32(ptr, baseOff + portOffset);
                int port = ((rawPort & 0xFF) << 8) | ((rawPort >> 8) & 0xFF);
                if (port == targetPort)
                {
                    int pid = Marshal.ReadInt32(ptr, baseOff + pidOffset);
                    if (pid > 0) pids.Add(pid);
                }
            }
        }
        catch { }
        finally
        {
            Marshal.FreeHGlobal(ptr);
        }
    }

    private static string ReadCleanLogTail(string logPath, int maxLines)
    {
        try
        {
            if (!File.Exists(logPath)) return "(no launcher log output)";
            string content;
            using (var fs = new FileStream(logPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
            using (var sr = new StreamReader(fs, Encoding.UTF8))
            {
                content = sr.ReadToEnd();
            }
            // Strip ANSI escape codes so error dialogs are clean and readable
            string clean = Regex.Replace(content, @"\x1B\[[0-9;?]*[A-Za-z]", string.Empty);
            string[] lines = clean.Split(new[] { "\r\n", "\n" }, StringSplitOptions.RemoveEmptyEntries);
            int start = Math.Max(0, lines.Length - maxLines);
            var sb = new StringBuilder();
            for (int i = start; i < lines.Length; i++)
            {
                sb.AppendLine(lines[i]);
            }
            return sb.ToString().Trim();
        }
        catch
        {
            return "(unable to read launcher log)";
        }
    }

    private static string FindProjectRoot(string startDir)
    {
        string dir = startDir;
        for (int i = 0; i < 4 && !string.IsNullOrEmpty(dir); i++)
        {
            string pkg = Path.Combine(dir, "package.json");
            string desktopPkg = Path.Combine(dir, "apps", "desktop", "package.json");
            if (File.Exists(pkg) && File.Exists(desktopPkg))
            {
                return dir;
            }
            DirectoryInfo parent = Directory.GetParent(dir);
            dir = parent != null ? parent.FullName : null;
        }
        return null;
    }

    private static string FindPnpm(string preferredDir)
    {
        if (!string.IsNullOrEmpty(preferredDir))
        {
            string pc = Path.Combine(preferredDir, "pnpm.cmd");
            if (File.Exists(pc)) return pc;
        }

        string[] candidates = new[]
        {
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "npm", "pnpm.cmd"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "pnpm", "pnpm.cmd"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "pnpm.cmd"),
        };

        string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? string.Empty;
        foreach (string rawDir in pathEnv.Split(Path.PathSeparator))
        {
            string dir = rawDir.Trim().Trim('"');
            if (string.IsNullOrEmpty(dir)) continue;
            string cmd = Path.Combine(dir, "pnpm.cmd");
            if (File.Exists(cmd)) return cmd;
            string exe = Path.Combine(dir, "pnpm.exe");
            if (File.Exists(exe)) return exe;
        }

        foreach (string c in candidates)
        {
            if (File.Exists(c)) return c;
        }

        return null;
    }
}
