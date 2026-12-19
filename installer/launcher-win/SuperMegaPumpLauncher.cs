using System;
using System.Diagnostics;
using System.IO;
using System.Threading;
using System.Windows.Forms;

internal static class SuperMegaPumpLauncher
{
    [STAThread]
    private static int Main(string[] args)
    {
        try
        {
            if (args != null)
            {
                for (int i = 0; i < args.Length - 1; i++)
                {
                    if (string.Equals(args[i], "--delay", StringComparison.OrdinalIgnoreCase))
                    {
                        int delayMs;
                        if (int.TryParse(args[i + 1], out delayMs) && delayMs > 0 && delayMs <= 15000)
                        {
                            Thread.Sleep(delayMs);
                        }
                        break;
                    }
                }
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

            string pnpmCmd = FindPnpm();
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

            string pumpHome = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                ".super-mega-pump"
            );
            Directory.CreateDirectory(pumpHome);

            // Use a per-launch log file so a handle held by a previous instance
            // can never block cmd.exe redirection from starting Super Mega Pump.
            try
            {
                string[] oldLogs = Directory.GetFiles(pumpHome, "launcher-*.log");
                Array.Sort(oldLogs, StringComparer.OrdinalIgnoreCase);
                for (int i = 0; i < oldLogs.Length - 4; i++)
                {
                    try { File.Delete(oldLogs[i]); } catch { }
                }
            }
            catch { }

            string logPath = Path.Combine(
                pumpHome,
                "launcher-" + DateTime.Now.ToString("yyyyMMdd-HHmmss-fff") + ".log"
            );

            var psi = new ProcessStartInfo
            {
                FileName = Environment.GetEnvironmentVariable("ComSpec") ?? "cmd.exe",
                Arguments = "/c \"\"" + pnpmCmd + "\" --filter @pump/desktop start > \"" + logPath + "\" 2>&1\"",
                WorkingDirectory = projectRoot,
                UseShellExecute = false,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden,
            };

            // Strip inherited npm/pnpm lifecycle vars so pnpm always resolves the workspace root
            var keysToRemove = new System.Collections.Generic.List<string>();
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

            Process.Start(psi);
            return 0;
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

    private static string FindPnpm()
    {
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
