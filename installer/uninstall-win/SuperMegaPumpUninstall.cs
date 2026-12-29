using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Forms;

// Visual uninstaller. Downloads installer/uninstall-windows.ps1 from GitHub, asks it what is
// installed (-Check), lets the user choose whether to also delete their chats and settings,
// then runs it and streams the output. Finally shows the result.
internal static class SuperMegaPumpUninstall
{
    private const string ScriptUrl =
        "https://raw.githubusercontent.com/MichaelKatic/super-mega-pump/main/installer/uninstall-windows.ps1";

    [STAThread]
    private static int Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new UninstallForm());
        return 0;
    }

    private sealed class UninstallForm : Form
    {
        private readonly Panel body = new Panel();
        private readonly Label title = new Label();
        private readonly Button nextBtn = new Button();
        private readonly Button cancelBtn = new Button();
        private int page; // 0 confirm, 1 working, 2 done
        private string script;
        private string installDir = "";
        private string dataDir = "";
        private bool dirty;
        private CheckBox dataCheck;
        private CheckBox dirtyCheck;
        private TextBox log;
        private ProgressBar bar;
        private Process proc;
        private int exitCode = -1;
        private readonly StringBuilder fullLog = new StringBuilder();

        public UninstallForm()
        {
            Text = "Super Mega Pump Uninstall";
            ClientSize = new Size(620, 420);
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
            nextBtn.SetBounds(426, 12, 90, 30);
            cancelBtn.SetBounds(526, 12, 80, 30);
            nextBtn.Click += OnNext;
            cancelBtn.Click += delegate { Close(); };
            footer.Controls.Add(nextBtn);
            footer.Controls.Add(cancelBtn);

            body.Dock = DockStyle.Fill;
            body.Padding = new Padding(24, 18, 24, 8);
            Controls.Add(body);
            Controls.Add(footer);
            Controls.Add(header);

            FormClosing += OnClosing;
            Shown += delegate { Go(0); };
        }

        private void OnClosing(object sender, FormClosingEventArgs e)
        {
            if (page == 1 && proc != null && !proc.HasExited)
            {
                if (MessageBox.Show("Uninstall is still running. Stop it and exit?", "Super Mega Pump Uninstall",
                        MessageBoxButtons.YesNo, MessageBoxIcon.Warning) != DialogResult.Yes)
                {
                    e.Cancel = true;
                    return;
                }
                try
                {
                    var psi = new ProcessStartInfo("taskkill", "/PID " + proc.Id + " /T /F")
                    { CreateNoWindow = true, UseShellExecute = false };
                    using (Process p = Process.Start(psi)) { p.WaitForExit(5000); }
                }
                catch { }
            }
        }

        private Label MakeLabel(string text, int top, int height, bool bold)
        {
            return new Label
            {
                Text = text, AutoSize = false, Left = 0, Top = top, Width = 560, Height = height,
                Font = bold ? new Font(Font, FontStyle.Bold) : Font,
            };
        }

        private string RunScript(string extraArgs, bool stream)
        {
            var psi = new ProcessStartInfo("powershell.exe",
                "-NoProfile -ExecutionPolicy Bypass -File \"" + script + "\" " + extraArgs)
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8,
            };
            using (Process p = Process.Start(psi))
            {
                string o = p.StandardOutput.ReadToEnd();
                p.WaitForExit();
                return o;
            }
        }

        private void Go(int target)
        {
            page = target;
            body.Controls.Clear();
            nextBtn.Enabled = true;
            cancelBtn.Visible = true;
            cancelBtn.Text = "Cancel";

            if (page == 0)
            {
                title.Text = "Uninstall Super Mega Pump";
                nextBtn.Text = "Uninstall";
                Cursor = Cursors.WaitCursor;
                try
                {
                    ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072; // TLS 1.2
                    string dir = Path.Combine(Path.GetTempPath(), "smp-uninstall");
                    Directory.CreateDirectory(dir);
                    script = Path.Combine(dir, "uninstall-windows.ps1");
                    using (var wc = new WebClient()) wc.DownloadFile(ScriptUrl, script);
                    foreach (string line in RunScript("-Check", false).Replace("\r", "").Split('\n'))
                    {
                        if (line.StartsWith("SMP_INSTALL_DIR=")) installDir = line.Substring(16).Trim();
                        else if (line.StartsWith("SMP_DATA_DIR=")) dataDir = line.Substring(13).Trim();
                        else if (line.StartsWith("SMP_DIRTY=")) dirty = line.Trim() == "SMP_DIRTY=1";
                    }
                }
                catch (Exception ex)
                {
                    Cursor = Cursors.Default;
                    body.Controls.Add(MakeLabel("Could not prepare the uninstaller:\r\n" + ex.Message, 0, 80, false));
                    nextBtn.Enabled = false;
                    return;
                }
                Cursor = Cursors.Default;

                if (installDir.Length == 0 && dataDir.Length == 0)
                {
                    body.Controls.Add(MakeLabel("Super Mega Pump doesn't appear to be installed on this computer.", 0, 40, false));
                    nextBtn.Enabled = false;
                    cancelBtn.Text = "Close";
                    return;
                }

                body.Controls.Add(MakeLabel(
                    "This will close Super Mega Pump and remove it from your computer:", 0, 24, false));
                body.Controls.Add(MakeLabel(
                    installDir.Length > 0
                        ? "  - The program folder:  " + installDir + "\r\n  - The Desktop shortcut"
                        : "  - (program folder not found)", 28, 44, false));
                body.Controls.Add(MakeLabel(
                    "Your own Node.js, Git and pnpm, and the original chat files of Claude Code, Codex " +
                    "and Antigravity, are never touched.", 78, 40, false));

                int y = 130;
                if (dataDir.Length > 0)
                {
                    dataCheck = new CheckBox
                    {
                        Left = 0, Top = y, Width = 570, Height = 44,
                        Text = "Also delete my chats and settings (" + dataDir + ").\r\n" +
                               "Leave unticked to keep them if you reinstall later.",
                    };
                    body.Controls.Add(dataCheck);
                    y += 54;
                }
                if (dirty)
                {
                    dirtyCheck = new CheckBox
                    {
                        Left = 0, Top = y, Width = 570, Height = 44, ForeColor = Color.Firebrick,
                        Text = "The program folder has uncommitted or unpushed git changes that will be lost. " +
                               "Tick to delete it anyway.",
                    };
                    dirtyCheck.CheckedChanged += delegate { nextBtn.Enabled = dirtyCheck.Checked; };
                    body.Controls.Add(dirtyCheck);
                    nextBtn.Enabled = false;
                }
            }
            else if (page == 1)
            {
                title.Text = "Uninstalling...";
                nextBtn.Enabled = false;
                cancelBtn.Enabled = false;
                body.Controls.Add(MakeLabel("Please wait, this can take a minute.", 0, 24, false));
                bar = new ProgressBar { Left = 0, Top = 30, Width = 560, Height = 18, Style = ProgressBarStyle.Marquee };
                log = new TextBox
                {
                    Left = 0, Top = 58, Width = 560, Height = 230,
                    Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical,
                    BackColor = Color.FromArgb(18, 18, 24), ForeColor = Color.Gainsboro,
                    Font = new Font("Consolas", 8.5f),
                };
                body.Controls.Add(bar);
                body.Controls.Add(log);
                StartUninstall();
            }
            else
            {
                cancelBtn.Visible = false;
                nextBtn.Text = "Finish";
                if (exitCode == 0)
                {
                    title.Text = "Super Mega Pump was uninstalled";
                    body.Controls.Add(MakeLabel("All done. Thanks for trying it.", 0, 30, true));
                }
                else
                {
                    title.Text = "Uninstall did not finish";
                    body.Controls.Add(MakeLabel("Something is still in use or went wrong. The last lines of output:", 0, 24, true));
                    body.Controls.Add(new TextBox
                    {
                        Left = 0, Top = 30, Width = 560, Height = 250, Multiline = true, ReadOnly = true,
                        ScrollBars = ScrollBars.Vertical, Font = new Font("Consolas", 8.5f),
                        Text = Tail(fullLog.ToString(), 40),
                    });
                }
            }
        }

        private static string Tail(string s, int lines)
        {
            string[] parts = s.Replace("\r", "").Split('\n');
            int start = Math.Max(0, parts.Length - lines);
            return string.Join("\r\n", parts, start, parts.Length - start);
        }

        private void OnNext(object sender, EventArgs e)
        {
            if (page == 0) Go(1);
            else if (page == 2) Close();
        }

        private void Append(string line)
        {
            fullLog.AppendLine(line);
            if (log != null && !log.IsDisposed) log.AppendText(line + "\r\n");
        }

        private void StartUninstall()
        {
            string args = "-Yes";
            if (dataCheck != null && dataCheck.Checked) args += " -RemoveData";
            if (dirtyCheck != null && dirtyCheck.Checked) args += " -Force";

            var worker = new System.ComponentModel.BackgroundWorker();
            worker.DoWork += delegate
            {
                var psi = new ProcessStartInfo("powershell.exe",
                    "-NoProfile -ExecutionPolicy Bypass -File \"" + script + "\" " + args)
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
                exitCode = proc.ExitCode;
            };
            worker.RunWorkerCompleted += delegate (object s, System.ComponentModel.RunWorkerCompletedEventArgs e)
            {
                if (e.Error != null)
                {
                    exitCode = -1;
                    Append("Uninstall failed: " + e.Error.Message);
                }
                Go(2);
            };
            worker.RunWorkerAsync();
        }
    }
}
