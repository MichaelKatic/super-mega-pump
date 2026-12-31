import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Session } from "@pump/shared";
import { findExecutable } from "../providers/claudeAdapter.js";
import { chatGptConversationUrl } from "./chatgptImport.js";

function findFirstExisting(candidates: string[]): string | null {
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return null;
}

function findVersionedAppExe(dir: string, exeName: string): string | null {
  try {
    if (!fs.existsSync(dir)) return null;
    const direct = path.join(dir, exeName);
    if (fs.existsSync(direct)) return direct;
    const entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name.startsWith("app-"))
      .map((d) => d.name)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const sub of entries) {
      const full = path.join(dir, sub, exeName);
      if (fs.existsSync(full)) return full;
    }
  } catch {
    // ignore inaccessible dirs
  }
  return null;
}

async function findClaudeDesktopApp(): Promise<string | null> {
  const home = os.homedir();
  if (process.platform === "win32") {
    const localAppData =
      process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local");
    const programFiles = process.env.ProgramFiles ?? "C:\\Program Files";
    const versioned = findVersionedAppExe(
      path.join(localAppData, "AnthropicClaude"),
      "claude.exe",
    );
    if (versioned) return versioned;
    return findFirstExisting([
      path.join(localAppData, "Programs", "claude-desktop", "Claude.exe"),
      path.join(localAppData, "Programs", "Claude", "Claude.exe"),
      path.join(programFiles, "Claude", "Claude.exe"),
      path.join(programFiles, "Anthropic", "Claude", "Claude.exe"),
    ]);
  }
  if (process.platform === "darwin") {
    return findFirstExisting([
      "/Applications/Claude.app",
      path.join(home, "Applications", "Claude.app"),
    ]);
  }
  return (await findExecutable("claude-desktop")) ?? null;
}

async function findAntigravityDesktopApp(): Promise<string | null> {
  const home = os.homedir();
  if (process.platform === "win32") {
    const localAppData =
      process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local");
    const programFiles = process.env.ProgramFiles ?? "C:\\Program Files";
    const direct = findFirstExisting([
      path.join(localAppData, "Programs", "antigravity", "Antigravity.exe"),
      path.join(localAppData, "Programs", "Antigravity", "Antigravity.exe"),
      path.join(programFiles, "Antigravity", "Antigravity.exe"),
      path.join(localAppData, "Programs", "antigravity", "bin", "antigravity.cmd"),
    ]);
    if (direct) return direct;
    return (await findExecutable("antigravity")) ?? null;
  }
  if (process.platform === "darwin") {
    const appPath = findFirstExisting([
      "/Applications/Antigravity.app",
      path.join(home, "Applications", "Antigravity.app"),
    ]);
    if (appPath) return appPath;
    return (await findExecutable("antigravity")) ?? null;
  }
  return (
    findFirstExisting([
      "/usr/bin/antigravity",
      "/usr/local/bin/antigravity",
      path.join(home, ".local", "bin", "antigravity"),
    ]) ?? (await findExecutable("antigravity")) ?? null
  );
}

async function findCodexDesktopApp(): Promise<string | null> {
  const home = os.homedir();
  if (process.platform === "win32") {
    const localAppData =
      process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local");
    const programFiles = process.env.ProgramFiles ?? "C:\\Program Files";
    const versioned = findVersionedAppExe(
      path.join(localAppData, "Codex"),
      "Codex.exe",
    );
    if (versioned) return versioned;
    return findFirstExisting([
      path.join(localAppData, "Programs", "Codex", "Codex.exe"),
      path.join(localAppData, "Programs", "codex", "Codex.exe"),
      path.join(programFiles, "Codex", "Codex.exe"),
      path.join(localAppData, "Programs", "ChatGPT", "ChatGPT.exe"),
    ]);
  }
  if (process.platform === "darwin") {
    return findFirstExisting([
      "/Applications/Codex.app",
      path.join(home, "Applications", "Codex.app"),
      "/Applications/ChatGPT.app",
    ]);
  }
  return (await findExecutable("codex-desktop")) ?? null;
}

function launchDesktopApp(appPath: string, args: string[], cwd: string): void {
  if (process.platform === "darwin" && appPath.endsWith(".app")) {
    const child = spawn("open", ["-a", appPath, ...args], {
      cwd,
      detached: true,
      stdio: "ignore",
    });
    child.unref();
    return;
  }
  const child = spawn(appPath, args, {
    cwd,
    detached: true,
    stdio: "ignore",
    windowsHide: false,
  });
  child.unref();
}

const SAFE_SESSION_ID_RE = /^[a-zA-Z0-9._-]{1,128}$/;

export function sanitizeExternalSessionId(sid: string | null): string | null {
  if (!sid) return null;
  const trimmed = sid.trim();
  return SAFE_SESSION_ID_RE.test(trimmed) ? trimmed : null;
}

function openUrlInBrowser(url: string): void {
  const [cmd, args] =
    process.platform === "win32"
      ? ["rundll32.exe", ["url.dll,FileProtocolHandler", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  const child = spawn(cmd, args as string[], { detached: true, stdio: "ignore" });
  child.on("error", () => {});
  child.unref();
}

function escapePosixSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function spawnDetachedTerminalCommand(cwd: string, args: string[]): void {
  if (process.platform === "win32") {
    const psCmd = args
      .map((a) => `'${a.replace(/'/g, "''")}'`)
      .join(" ");
    const child = spawn(
      "cmd.exe",
      ["/c", "start", "", "powershell.exe", "-NoExit", "-Command", `& ${psCmd}`],
      { cwd, detached: true, stdio: "ignore" },
    );
    child.unref();
  } else if (process.platform === "darwin") {
    const safeCmd = `cd ${escapePosixSingleQuote(cwd)} && ${args.map(escapePosixSingleQuote).join(" ")}`;
    const appleScriptCmd = safeCmd.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    const child = spawn(
      "osascript",
      ["-e", `tell application "Terminal" to do script "${appleScriptCmd}"`],
      { detached: true, stdio: "ignore" },
    );
    child.unref();
  } else {
    const safeCmd = `${args.map(escapePosixSingleQuote).join(" ")}; exec sh`;
    const child = spawn(
      "x-terminal-emulator",
      ["-e", "sh", "-c", safeCmd],
      { cwd, detached: true, stdio: "ignore" },
    );
    child.unref();
  }
}

export async function openSessionInOriginTool(
  session: Session,
): Promise<{ ok: boolean; launched: string; message?: string }> {
  const rawSid = session.externalSessionId;
  // ChatGPT conversations (from the Codex Desktop catalog or a ChatGPT export) live on chatgpt.com.
  const chatGptUrl = rawSid?.startsWith("chatgpt:") ? chatGptConversationUrl(rawSid) : null;
  if (chatGptUrl) {
    openUrlInBrowser(chatGptUrl);
    return { ok: true, launched: chatGptUrl, message: "Opened the conversation on chatgpt.com" };
  }
  const sid = sanitizeExternalSessionId(rawSid);
  if (rawSid && !sid) {
    return {
      ok: false,
      launched: session.originTool,
      message: "Refused to launch: external session ID contains unsafe characters.",
    };
  }

  switch (session.originTool) {
    case "antigravity": {
      const desktop = await findAntigravityDesktopApp();
      if (desktop) {
        launchDesktopApp(desktop, [session.cwd], session.cwd);
        return {
          ok: true,
          launched: desktop,
          message: `Opened ${path.basename(session.cwd)} in Antigravity Desktop`,
        };
      }
      const agyCli = await findExecutable("agy");
      if (agyCli) {
        const cmdArgs = sid ? ["agy", "--resume", sid] : ["agy"];
        spawnDetachedTerminalCommand(session.cwd, cmdArgs);
        return {
          ok: true,
          launched: cmdArgs.join(" "),
          message: `Antigravity Desktop not found; launched CLI \`${cmdArgs.join(" ")}\``,
        };
      }
      return {
        ok: false,
        launched: "antigravity",
        message: "Antigravity desktop app or CLI not found on this machine.",
      };
    }

    case "claude_code": {
      const desktop = await findClaudeDesktopApp();
      if (desktop) {
        launchDesktopApp(desktop, [], session.cwd);
        return {
          ok: true,
          launched: desktop,
          message: "Opened in Claude Desktop",
        };
      }
      const cmdArgs = sid ? ["claude", "--resume", sid] : ["claude"];
      spawnDetachedTerminalCommand(session.cwd, cmdArgs);
      return {
        ok: true,
        launched: cmdArgs.join(" "),
        message: `Claude Desktop not found; launched CLI \`${cmdArgs.join(" ")}\``,
      };
    }

    case "codex": {
      const desktop = await findCodexDesktopApp();
      if (desktop) {
        launchDesktopApp(desktop, [session.cwd], session.cwd);
        return {
          ok: true,
          launched: desktop,
          message: `Opened ${path.basename(session.cwd)} in Codex Desktop`,
        };
      }
      const cmdArgs = sid ? ["codex", "resume", sid] : ["codex"];
      spawnDetachedTerminalCommand(session.cwd, cmdArgs);
      return {
        ok: true,
        launched: cmdArgs.join(" "),
        message: `Codex Desktop not found; launched CLI \`${cmdArgs.join(" ")}\``,
      };
    }

    case "gemini_cli": {
      const desktop = await findAntigravityDesktopApp();
      if (desktop) {
        launchDesktopApp(desktop, [session.cwd], session.cwd);
        return {
          ok: true,
          launched: desktop,
          message: `Opened ${path.basename(session.cwd)} in Antigravity Desktop`,
        };
      }
      const cmdArgs = sid ? ["agy", "--resume", sid] : ["gemini"];
      spawnDetachedTerminalCommand(session.cwd, cmdArgs);
      return {
        ok: true,
        launched: cmdArgs.join(" "),
        message: `Launched CLI \`${cmdArgs.join(" ")}\``,
      };
    }

    default:
      return {
        ok: false,
        launched: "pump",
        message: "This conversation was created natively in Super Mega Pump.",
      };
  }
}
