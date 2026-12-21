import { execFile } from "node:child_process";
import type { ProviderId } from "@pump/shared";

export interface CliInstallResult {
  ok: boolean;
  /** Tail of the installer's output (or the reason it could not run). */
  output: string;
  /** Set when there is no safe automatic install: a page to install it from. */
  manualUrl?: string;
}

interface InstallPlan {
  command?: string;
  args?: string[];
  manualUrl?: string;
}

/**
 * Fixed, allow-listed install commands (nothing here comes from user input).
 * Providers without a known package manager install point to their download page.
 */
export function installPlanFor(
  provider: ProviderId,
  platform: NodeJS.Platform = process.platform,
): InstallPlan {
  switch (provider) {
    case "claude":
      return { command: "npm", args: ["install", "-g", "@anthropic-ai/claude-code"] };
    case "codex":
      return { command: "npm", args: ["install", "-g", "@openai/codex"] };
    case "ollama":
      return platform === "win32"
        ? {
            command: "winget",
            args: [
              "install",
              "--id",
              "Ollama.Ollama",
              "-e",
              "--silent",
              "--accept-source-agreements",
              "--accept-package-agreements",
            ],
          }
        : { manualUrl: "https://ollama.com/download" };
    case "agy":
      // Google's documented one-liner (irm ... | iex), run through PowerShell
      return platform === "win32"
        ? {
            command: "powershell",
            args: [
              "-NoProfile",
              "-ExecutionPolicy",
              "Bypass",
              "-Command",
              "irm https://antigravity.google/cli/install.ps1 | iex",
            ],
          }
        : { manualUrl: "https://antigravity.google/download" };
    default:
      return {};
  }
}

export function installProviderCli(provider: ProviderId): Promise<CliInstallResult> {
  const plan = installPlanFor(provider);
  if (!plan.command) {
    return Promise.resolve({
      ok: false,
      output: "There is no automatic installer for this tool.",
      ...(plan.manualUrl ? { manualUrl: plan.manualUrl } : {}),
    });
  }
  return new Promise((resolve) => {
    execFile(
      plan.command!,
      plan.args ?? [],
      {
        timeout: 5 * 60_000,
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
        // npm/winget are .cmd shims on Windows; the arguments are fixed above
        // (powershell.exe is a real binary, and its "|" must not reach cmd.exe)
        shell: process.platform === "win32" && plan.command !== "powershell",
      },
      (err, stdout, stderr) => {
        const output = `${stdout ?? ""}\n${stderr ?? ""}`.trim().slice(-1500);
        if (err) {
          const missingTool =
            (err as NodeJS.ErrnoException).code === "ENOENT" ||
            /not recognized|command not found/i.test(output);
          resolve({
            ok: false,
            output: missingTool
              ? `${plan.command} was not found on this computer, so it can't be used to install this tool.`
              : output || err.message,
          });
          return;
        }
        resolve({ ok: true, output });
      },
    );
  });
}
