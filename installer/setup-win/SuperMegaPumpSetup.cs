using System;
using System.Diagnostics;
using System.IO;
using System.Net;

// Tiny bootstrapper: downloads installer/install-windows.ps1 from GitHub and runs it.
// The script itself installs Node/Git (via winget) if missing, clones the repo,
// builds it, and creates SuperMegaPump.exe plus a Desktop shortcut.
internal static class SuperMegaPumpSetup
{
    private const string ScriptUrl =
        "https://raw.githubusercontent.com/MichaelKatic/super-mega-pump/main/installer/install-windows.ps1";

    private static int Main(string[] args)
    {
        Console.Title = "Super Mega Pump Setup";
        Console.WriteLine("Super Mega Pump Setup");
        Console.WriteLine("=====================");
        try
        {
            ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072; // TLS 1.2
            // Keep the script inside an 'installer' subfolder so it doesn't mistake a
            // parent directory for an existing repo checkout.
            string dir = Path.Combine(Path.GetTempPath(), "smp-setup", "installer");
            Directory.CreateDirectory(dir);
            string script = Path.Combine(dir, "install-windows.ps1");

            Console.WriteLine("Downloading installer...");
            using (var wc = new WebClient()) wc.DownloadFile(ScriptUrl, script);

            var psi = new ProcessStartInfo("powershell.exe",
                "-NoProfile -ExecutionPolicy Bypass -File \"" + script + "\" " + string.Join(" ", args))
            { UseShellExecute = false };
            using (var p = Process.Start(psi))
            {
                p.WaitForExit();
                if (p.ExitCode != 0) return Fail("Installer exited with code " + p.ExitCode + ".");
            }
        }
        catch (Exception ex)
        {
            return Fail(ex.Message);
        }
        Console.WriteLine();
        Console.WriteLine("Done. Press any key to close.");
        Console.ReadKey(true);
        return 0;
    }

    private static int Fail(string msg)
    {
        Console.ForegroundColor = ConsoleColor.Red;
        Console.WriteLine();
        Console.WriteLine("Setup failed: " + msg);
        Console.ResetColor();
        Console.WriteLine("Press any key to close.");
        Console.ReadKey(true);
        return 1;
    }
}
