using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Forms;

// Step-through setup wizard. Welcome -> choose which local AI tools' chats to import ->
// install (downloads installer/install-windows.ps1 from GitHub and runs it, streaming its
// output into the window) -> done. The chosen import options are passed to the script,
// which saves them to ~/.super-mega-pump/import-prefs.json.
internal static class SuperMegaPumpSetup
{
    private const string ScriptUrl =
        "https://raw.githubusercontent.com/MichaelKatic/super-mega-pump/main/installer/install-windows.ps1";

    [STAThread]
    private static int Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new SetupForm(args));
        return 0;
    }

    internal sealed class ToolInfo
    {
        public string Id;
        public string Label;
        public bool Detected;
        public bool HasChats;
    }

    internal static List<ToolInfo> DetectTools()
    {
        string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        string codexHome = Environment.GetEnvironmentVariable("CODEX_HOME");
        string codexDir = string.IsNullOrEmpty(codexHome)
            ? Path.Combine(home, ".codex", "sessions")
            : Path.Combine(codexHome, "sessions");
        var list = new List<ToolInfo>();
        list.Add(MakeTool("claude", "Claude Code", Path.Combine(home, ".claude", "projects"), new[] { "claude" }));
        list.Add(MakeTool("codex", "OpenAI Codex", codexDir, new[] { "codex" }));
        list.Add(MakeTool("antigravity", "Google Antigravity",
            Path.Combine(home, ".gemini", "antigravity", "brain"), new[] { "antigravity", "agy" }));
        return list;
    }

    private static ToolInfo MakeTool(string id, string label, string dataDir, string[] cliNames)
    {
        bool hasData = Directory.Exists(dataDir);
        return new ToolInfo
        {
            Id = id,
            Label = label,
            HasChats = hasData,
            Detected = hasData || OnPath(cliNames),
        };
    }

    private static bool OnPath(string[] names)
    {
        string[] exts = new[] { "", ".exe", ".cmd", ".bat", ".ps1" };
        string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? "";
        foreach (string raw in pathEnv.Split(Path.PathSeparator))
        {
            string dir = raw.Trim().Trim('"');
            if (dir.Length == 0) continue;
            foreach (string n in names)
                foreach (string e in exts)
                {
                    try { if (File.Exists(Path.Combine(dir, n + e))) return true; } catch { }
                }
        }
        return false;
    }

    private sealed class SetupForm : Form
    {
        private readonly string[] passthroughArgs;
        private readonly Panel body = new Panel();
        private readonly Label title = new Label();
        private readonly Button backBtn = new Button();
        private readonly Button nextBtn = new Button();
        private readonly Button cancelBtn = new Button();
        private int page; // 0 welcome, 1 import, 2 installing, 3 done
        private List<ToolInfo> tools;
        private readonly List<CheckBox> toolChecks = new List<CheckBox>();
        private CheckBox autoNewCheck;
        private TextBox log;
        private ProgressBar bar;
        private Process proc;
        private bool installOk;
        private string launcherPath;
        private CheckBox launchCheck;
        private readonly StringBuilder fullLog = new StringBuilder();

        public SetupForm(string[] args)
        {
            passthroughArgs = args;
            Text = "Super Mega Pump Setup";
            ClientSize = new Size(620, 440);
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            Font = new Font("Segoe UI", 9f);
            BackColor = Color.White;

            Panel header = new Panel { Dock = DockStyle.Top, Height = 64, BackColor = Color.FromArgb(14, 12, 34) };
            title.ForeColor = Color.White;
            title.Font = new Font("Segoe UI Semibold", 14f);
            title.AutoSize = true;
            title.Location = new Point(20, 18);
            header.Controls.Add(title);

            Panel footer = new Panel { Dock = DockStyle.Bottom, Height = 54, BackColor = Color.FromArgb(244, 244, 247) };
            backBtn.Text = "< Back"; backBtn.SetBounds(340, 12, 80, 30);
            nextBtn.Text = "Next >"; nextBtn.SetBounds(426, 12, 90, 30);
            cancelBtn.Text = "Cancel"; cancelBtn.SetBounds(526, 12, 80, 30);
            backBtn.Click += delegate { Go(page - 1); };
            nextBtn.Click += OnNext;
            cancelBtn.Click += delegate { Close(); };
            footer.Controls.Add(backBtn);
            footer.Controls.Add(nextBtn);
            footer.Controls.Add(cancelBtn);

            body.Dock = DockStyle.Fill;
            body.Padding = new Padding(24, 18, 24, 8);
            Controls.Add(body);
            Controls.Add(footer);
            Controls.Add(header);

            FormClosing += OnClosing;
            Go(0);
        }

        private void OnClosing(object sender, FormClosingEventArgs e)
        {
            if (page == 2 && proc != null && !proc.HasExited)
            {
                if (MessageBox.Show("Setup is still running. Stop it and exit?", "Super Mega Pump Setup",
                        MessageBoxButtons.YesNo, MessageBoxIcon.Warning) != DialogResult.Yes)
                {
                    e.Cancel = true;
                    return;
                }
                try { KillTree(proc.Id); } catch { }
            }
        }

        private static void KillTree(int pid)
        {
            var psi = new ProcessStartInfo("taskkill", "/PID " + pid + " /T /F")
            { CreateNoWindow = true, UseShellExecute = false };
            using (Process p = Process.Start(psi)) { p.WaitForExit(5000); }
        }

        private Label MakeLabel(string text, int top, bool bold)
        {
            var l = new Label
            {
                Text = text,
                AutoSize = false,
                Left = 0,
                Top = top,
                Width = 560,
                Height = 40,
                Font = bold ? new Font(Font, FontStyle.Bold) : Font,
            };
            return l;
        }

        private void Go(int target)
        {
            page = target;
            body.Controls.Clear();
            backBtn.Visible = page == 1;
            backBtn.Enabled = true;
            nextBtn.Enabled = true;
            cancelBtn.Enabled = true;
            cancelBtn.Text = "Cancel";

            if (page == 0)
            {
                title.Text = "Welcome to Super Mega Pump";
                Label l = MakeLabel(
                    "This wizard installs Super Mega Pump on your computer.\r\n\r\n" +
                    "It will check for Git, download the project, and install everything it needs " +
                    "(using a private copy of Node.js if yours is missing or unsupported - your own " +
                    "Node.js is never changed).\r\n\r\n" +
                    "Next you can choose whether to bring in your existing AI chats.",
                    0, false);
                l.Height = 200;
                body.Controls.Add(l);
                nextBtn.Text = "Next >";
            }
            else if (page == 1)
            {
                title.Text = "Import your existing chats";
                if (tools == null) tools = DetectTools();
                body.Controls.Add(MakeLabel(
                    "We looked for AI tools on this computer. Tick the ones whose chat history " +
                    "you want in Super Mega Pump.", 0, false));
                toolChecks.Clear();
                int y = 52;
                foreach (ToolInfo t in tools)
                {
                    var cb = new CheckBox
                    {
                        Left = 8,
                        Top = y,
                        Width = 540,
                        Height = 24,
                        Checked = t.Detected,
                        Text = "Import " + t.Label + " chats   (" +
                               (t.Detected ? (t.HasChats ? "installed, chats found" : "installed") : "not found") + ")",
                        Tag = t.Id,
                    };
                    cb.CheckedChanged += delegate { SyncAutoNew(); };
                    toolChecks.Add(cb);
                    body.Controls.Add(cb);
                    y += 30;
                }
                autoNewCheck = new CheckBox
                {
                    Left = 8,
                    Top = y + 14,
                    Width = 560,
                    Height = 44,
                    Checked = AnyChecked(),
                    Text = "Also import chats from tools I install in the future (no need to ask again)",
                };
                body.Controls.Add(autoNewCheck);
                body.Controls.Add(new Label
                {
                    Left = 28, Top = y + 56, Width = 540, Height = 36,
                    ForeColor = Color.Gray,
                    Text = "You can change all of this later in Settings > Import.",
                });
                nextBtn.Text = "Install";
            }
            else if (page == 2)
            {
                title.Text = "Installing...";
                backBtn.Visible = false;
                nextBtn.Enabled = false;
                body.Controls.Add(MakeLabel(
                    "This can take a few minutes. Windows may ask for permission to install Git.", 0, false));
                bar = new ProgressBar { Left = 0, Top = 40, Width = 560, Height = 18, Style = ProgressBarStyle.Marquee };
                log = new TextBox
                {
                    Left = 0, Top = 68, Width = 560, Height = 230,
                    Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical,
                    BackColor = Color.FromArgb(18, 18, 24), ForeColor = Color.Gainsboro,
                    Font = new Font("Consolas", 8.5f),
                };
                body.Controls.Add(bar);
                body.Controls.Add(log);
                StartInstall();
            }
            else
            {
                backBtn.Visible = false;
                cancelBtn.Visible = false;
                nextBtn.Text = "Finish";
                if (installOk)
                {
                    title.Text = "Super Mega Pump is installed";
                    body.Controls.Add(MakeLabel("Setup finished successfully.", 0, true));
                    launchCheck = new CheckBox
                    {
                        Left = 0, Top = 50, Width = 400, Height = 24, Checked = true,
                        Text = "Launch Super Mega Pump now",
                    };
                    body.Controls.Add(launchCheck);
                }
                else
                {
                    title.Text = "Setup did not finish";
                    body.Controls.Add(MakeLabel("Something went wrong. The last lines of output:", 0, true));
                    var t = new TextBox
                    {
                        Left = 0, Top = 30, Width = 560, Height = 250, Multiline = true, ReadOnly = true,
                        ScrollBars = ScrollBars.Vertical, Font = new Font("Consolas", 8.5f),
                        Text = Tail(fullLog.ToString(), 40),
                    };
                    body.Controls.Add(t);
                }
            }
        }

        private bool AnyChecked()
        {
            foreach (CheckBox c in toolChecks) if (c.Checked) return true;
            return false;
        }

        private void SyncAutoNew()
        {
            // Ticking any tool implies future tools are wanted too; the user can still untick it.
            if (autoNewCheck != null && AnyChecked()) autoNewCheck.Checked = true;
        }

        private void OnNext(object sender, EventArgs e)
        {
            if (page == 0) Go(1);
            else if (page == 1) Go(2);
            else if (page == 3)
            {
                if (installOk && launchCheck != null && launchCheck.Checked) LaunchApp();
                Close();
            }
        }

        private void LaunchApp()
        {
            try
            {
                if (!string.IsNullOrEmpty(launcherPath) && File.Exists(launcherPath))
                    Process.Start(new ProcessStartInfo(launcherPath) { UseShellExecute = true });
            }
            catch { }
        }

        private static string Tail(string s, int lines)
        {
            string[] parts = s.Replace("\r", "").Split('\n');
            int start = Math.Max(0, parts.Length - lines);
            return string.Join("\r\n", parts, start, parts.Length - start);
        }

        private void Append(string line)
        {
            if (line == null) return;
            fullLog.AppendLine(line);
            Match m = Regex.Match(line, @"Windows launcher\s*:\s*(.+\.exe)");
            if (m.Success) launcherPath = m.Groups[1].Value.Trim();
            if (log != null && !log.IsDisposed)
            {
                log.AppendText(line + "\r\n");
            }
        }

        private void StartInstall()
        {
            var choices = new List<string>();
            foreach (CheckBox c in toolChecks) choices.Add((string)c.Tag + "=" + (c.Checked ? "1" : "0"));
            string importArg = string.Join(",", choices.ToArray());
            string autoNew = (autoNewCheck != null && autoNewCheck.Checked) ? "1" : "0";

            var worker = new System.ComponentModel.BackgroundWorker();
            worker.DoWork += delegate
            {
                ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072; // TLS 1.2
                string dir = Path.Combine(Path.GetTempPath(), "smp-setup", "installer");
                Directory.CreateDirectory(dir);
                string script = Path.Combine(dir, "install-windows.ps1");
                Invoke((MethodInvoker)delegate { Append("Downloading installer..."); });
                using (var wc = new WebClient()) wc.DownloadFile(ScriptUrl, script);

                var psi = new ProcessStartInfo("powershell.exe",
                    "-NoProfile -ExecutionPolicy Bypass -File \"" + script + "\" -ImportChoices \"" + importArg +
                    "\" -AutoImportNew \"" + autoNew + "\" " + string.Join(" ", passthroughArgs))
                {
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    StandardOutputEncoding = Encoding.UTF8,
                    StandardErrorEncoding = Encoding.UTF8,
                };
                proc = new Process { StartInfo = psi, EnableRaisingEvents = true };
                DataReceivedEventHandler h = delegate (object s, DataReceivedEventArgs d)
                {
                    if (d.Data == null) return;
                    string clean = Regex.Replace(d.Data, "\u001b\\[[0-9;]*[A-Za-z]", "").TrimEnd();
                    if (clean.Length == 0) return;
                    try { BeginInvoke((MethodInvoker)delegate { Append(clean); }); } catch { }
                };
                proc.OutputDataReceived += h;
                proc.ErrorDataReceived += h;
                proc.Start();
                proc.BeginOutputReadLine();
                proc.BeginErrorReadLine();
                proc.WaitForExit();
                installOk = proc.ExitCode == 0;
                if (!installOk) Invoke((MethodInvoker)delegate { Append("Installer exited with code " + proc.ExitCode + "."); });
            };
            worker.RunWorkerCompleted += delegate (object s, System.ComponentModel.RunWorkerCompletedEventArgs e)
            {
                if (e.Error != null)
                {
                    installOk = false;
                    Append("Setup failed: " + e.Error.Message);
                }
                Go(3);
            };
            worker.RunWorkerAsync();
        }
    }
}
