import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { app, BrowserWindow, dialog, ipcMain, Menu, screen, shell } from "electron";
import WebSocket from "ws";
import type {
  DaemonBroadcast,
  DaemonMethod,
  RpcErrorEnvelope,
  RpcResponseEnvelope,
} from "@pump/shared";

interface DaemonStateFile {
  pid: number;
  port: number;
  token: string;
  startedAt: number;
  version: string;
}

interface DesktopStateFile {
  pid: number;
  parentPid: number;
  controlPort: number;
  token: string;
  vitePort: number | null;
  startedAt: number;
  repoRoot: string | null;
  packaged: boolean;
}

const PUMP_HOME =
  process.env.PUMP_HOME_DIR ?? path.join(os.homedir(), ".super-mega-pump");
const DAEMON_STATE_PATH = path.join(PUMP_HOME, "daemon.json");
const DAEMON_LOG_PATH = path.join(PUMP_HOME, "daemon.log");
const DESKTOP_STATE_PATH = path.join(PUMP_HOME, "desktop.json");
const DESKTOP_CRASH_LOG_PATH = path.join(PUMP_HOME, "desktop-crash.log");
const UI_PREFS_PATH = path.join(PUMP_HOME, "ui-prefs.json");
const DEFAULT_DAEMON_PORT = 47831;
const DESKTOP_BOOTED_AT = Date.now();

function logDesktopEvent(
  level: "info" | "warn" | "error",
  message: string,
  details?: unknown,
): void {
  const ts = new Date().toISOString();
  let suffix = "";
  if (details !== undefined) {
    if (details instanceof Error) {
      suffix = ` ${details.stack ?? details.message}`;
    } else {
      try {
        suffix = ` ${JSON.stringify(details)}`;
      } catch {
        suffix = ` ${String(details)}`;
      }
    }
  }
  const line = `[${ts}] [desktop:${level}] (pid=${process.pid}) ${message}${suffix}`;
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);

  if (level === "warn" || level === "error") {
    try {
      fs.mkdirSync(PUMP_HOME, { recursive: true });
      try {
        const st = fs.statSync(DESKTOP_CRASH_LOG_PATH);
        if (st.size > 1024 * 1024) {
          const prev = DESKTOP_CRASH_LOG_PATH + ".prev";
          try {
            fs.unlinkSync(prev);
          } catch {
            // ignore
          }
          fs.renameSync(DESKTOP_CRASH_LOG_PATH, prev);
        }
      } catch {
        // file may not exist yet
      }
      fs.appendFileSync(DESKTOP_CRASH_LOG_PATH, line + "\n", "utf8");
    } catch {
      // ignore log file write errors
    }
  }
}

/**
 * The installer may place a private portable Node 22 at <repo>/.smp/node when the system Node is
 * missing or unsupported (native modules have no prebuilds for newer Node). Prefer it for the daemon.
 */
function resolveDaemonNode(scriptPath: string): string {
  let dir = path.dirname(scriptPath);
  for (let i = 0; i < 8; i++) {
    const candidate = path.join(dir, ".smp", "node", process.platform === "win32" ? "node.exe" : "bin/node");
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return "node";
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === "EPERM";
  }
}

function timingSafeTokenEqual(provided: string | null, expected: string): boolean {
  if (!provided) return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

process.on("uncaughtException", (err) => {
  logDesktopEvent("error", "uncaughtException", err);
});

process.on("unhandledRejection", (reason) => {
  logDesktopEvent("error", "unhandledRejection", reason);
});

app.on("child-process-gone", (_event, details) => {
  if (details.reason !== "clean-exit") {
    logDesktopEvent("error", "child-process-gone", details);
  }
});

function readAllUiPrefs(): Record<string, unknown> {
  try {
    const raw = fs.readFileSync(UI_PREFS_PATH, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function writeUiPrefKey(key: string, value: unknown): void {
  try {
    fs.mkdirSync(PUMP_HOME, { recursive: true });
    const all = readAllUiPrefs();
    all[key] = value;
    fs.writeFileSync(UI_PREFS_PATH, JSON.stringify(all, null, 2), "utf8");
  } catch {
    // ignore storage errors
  }
}

let mainWindow: BrowserWindow | null = null;
let daemonWs: WebSocket | null = null;
let controlServer: http.Server | null = null;
let relaunchStatusInterval: NodeJS.Timeout | null = null;
let isRecreatingWindow = false;
let isQuitting = false;
const rendererCrashTimestamps: number[] = [];

function safeSendToRenderer(channel: string, ...args: unknown[]): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const wc = mainWindow.webContents;
  if (!wc || wc.isDestroyed() || wc.isCrashed()) return;
  try {
    wc.send(channel, ...args);
  } catch {
    // Ignore transient disposal during reload/navigation
  }
}
let connectingPromise: Promise<WebSocket> | null = null;
let speechProc: ChildProcess | null = null;

function stopNativeSpeechProc(): void {
  if (speechProc) {
    try {
      speechProc.kill();
    } catch {
      // ignore
    }
    speechProc = null;
  }
}

function startNativeSpeechProc(): { ok: boolean; error?: string } {
  if (process.platform !== "win32") {
    return { ok: false, error: "Native speech helper is Windows-only" };
  }
  stopNativeSpeechProc();

  const psScript = [
    "$ErrorActionPreference = 'Stop'",
    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
    "Add-Type -AssemblyName System.Speech",
    "$rec = New-Object System.Speech.Recognition.SpeechRecognitionEngine",
    "$rec.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))",
    "$rec.SetInputToDefaultAudioDevice()",
    "$null = Register-ObjectEvent -InputObject $rec -EventName SpeechHypothesized -Action { $t = $Event.SourceEventArgs.Result.Text; if ($t) { [Console]::Out.WriteLine('INTERIM:' + $t); [Console]::Out.Flush() } }",
    "$null = Register-ObjectEvent -InputObject $rec -EventName SpeechRecognized -Action { $t = $Event.SourceEventArgs.Result.Text; if ($t) { [Console]::Out.WriteLine('FINAL:' + $t); [Console]::Out.Flush() } }",
    "$rec.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Multiple)",
    "[Console]::Out.WriteLine('READY')",
    "[Console]::Out.Flush()",
    "while ($true) { Start-Sleep -Milliseconds 150 }",
  ].join("; ");

  try {
    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", psScript],
      { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    speechProc = child;

    let stdoutBuf = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      stdoutBuf += chunk.toString("utf8");
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() ?? "";
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        if (line === "READY") {
          safeSendToRenderer("pump:speechEvent", { type: "ready" });
        } else if (line.startsWith("INTERIM:")) {
          safeSendToRenderer("pump:speechEvent", {
            type: "interim",
            text: line.slice("INTERIM:".length),
          });
        } else if (line.startsWith("FINAL:")) {
          safeSendToRenderer("pump:speechEvent", {
            type: "final",
            text: line.slice("FINAL:".length),
          });
        }
      }
    });

    let stderrBuf = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      stderrBuf += chunk.toString("utf8");
    });

    child.on("exit", (code) => {
      if (speechProc === child) {
        speechProc = null;
        if (code && code !== 0 && stderrBuf.trim()) {
          safeSendToRenderer("pump:speechEvent", {
            type: "error",
            message: stderrBuf.trim().split(/\r?\n/)[0] ?? "Speech engine exited",
          });
        } else {
          safeSendToRenderer("pump:speechEvent", { type: "stopped" });
        }
      }
    });

    return { ok: true };
  } catch (err: unknown) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

const pendingRpc = new Map<
  string,
  { resolve: (v: unknown) => void; reject: (e: Error) => void }
>();

// Direct local-FS fast-path cache: populated from daemon project responses so
// fs.listDir / fs.readFile / fs.writeFile run in <2ms in Electron main process
// without waiting on pump-daemon's WebSocket or background collector.
const projectRootById = new Map<string, string>();

function resolveProjectTarget(rootPath: string, relativePath?: string): {
  root: string;
  rel: string;
  target: string;
} {
  const root = path.resolve(rootPath);
  const rel = (relativePath ?? "").replace(/^[\\/]+/, "");
  const target = rel ? path.resolve(root, rel) : root;
  const rootLower = root.toLowerCase();
  const targetLower = target.toLowerCase();
  if (
    targetLower !== rootLower &&
    !targetLower.startsWith(rootLower + path.sep)
  ) {
    throw new Error("Path escapes project root");
  }
  return { root, rel, target };
}

async function localListDir(rootPath: string, relativePath?: string) {
  const { root, rel, target } = resolveProjectTarget(rootPath, relativePath);
  const dirents = await fs.promises.readdir(target, { withFileTypes: true });
  const entries = dirents.map((d) => {
    const full = path.join(target, d.name);
    const relPath = path.relative(root, full).replaceAll("\\", "/");
    return {
      name: d.name,
      relativePath: relPath,
      kind: d.isDirectory() ? ("directory" as const) : ("file" as const),
    };
  });
  entries.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "directory" ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  });
  return {
    rootPath: root,
    relativePath: rel.replaceAll("\\", "/"),
    entries,
  };
}

async function localReadFile(
  projectId: string,
  rootPath: string,
  relativePath: string,
) {
  const { root, target } = resolveProjectTarget(rootPath, relativePath);
  const fd = await fs.promises.open(target, "r");
  try {
    const st = await fd.stat();
    if (!st.isFile()) {
      throw new Error("Target is not a file");
    }
    const MAX_BYTES = 512 * 1024;
    const truncated = st.size > MAX_BYTES;
    const readLen = Math.min(st.size, MAX_BYTES);
    const buf = Buffer.alloc(readLen);
    if (readLen > 0) {
      await fd.read(buf, 0, readLen, 0);
    }
    const probeLen = Math.min(buf.length, 4096);
    let isBinary = false;
    for (let i = 0; i < probeLen; i++) {
      if (buf[i] === 0) {
        isBinary = true;
        break;
      }
    }
    return {
      projectId,
      relativePath: path.relative(root, target).replaceAll("\\", "/"),
      absolutePath: target,
      content: isBinary ? "" : buf.toString("utf8"),
      size: st.size,
      isBinary,
      truncated,
    };
  } finally {
    await fd.close();
  }
}

async function localWriteFile(
  rootPath: string,
  relativePath: string,
  content: string,
) {
  const { target } = resolveProjectTarget(rootPath, relativePath);
  await fs.promises.writeFile(target, content, "utf8");
  const st = await fs.promises.stat(target);
  return { ok: true, size: st.size };
}

interface HealthInfo {
  ok: boolean;
  pid: number;
  startedAt?: number;
  activeSessions?: number;
}

function getHealth(port: number): Promise<HealthInfo | null> {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${port}/health`, (res) => {
      let body = "";
      res.on("data", (c) => {
        body += String(c);
      });
      res.on("end", () => {
        if (res.statusCode !== 200) return resolve(null);
        try {
          resolve(JSON.parse(body) as HealthInfo);
        } catch {
          resolve(null);
        }
      });
    });
    req.on("error", () => resolve(null));
    req.setTimeout(1000, () => {
      req.destroy();
      resolve(null);
    });
  });
}

type DaemonShutdownResult = "stopped" | "busy" | "failed";

function requestDaemonShutdown(
  port: number,
  token: string,
): Promise<DaemonShutdownResult> {
  return new Promise((resolve) => {
    const req = http.request(
      `http://127.0.0.1:${port}/shutdown`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      },
      (res) => {
        res.resume();
        if (res.statusCode === 200) return resolve("stopped");
        if (res.statusCode === 409) return resolve("busy");
        return resolve("failed");
      },
    );
    req.on("error", () => resolve("failed"));
    req.setTimeout(1500, () => {
      req.destroy();
      resolve("failed");
    });
    req.end();
  });
}

async function waitForPidExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return !isPidAlive(pid);
}

async function stopDaemonCleanly(
  state: DaemonStateFile,
): Promise<"stopped" | "busy" | "still_alive"> {
  const res = await requestDaemonShutdown(state.port, state.token);
  if (res === "busy") return "busy";

  if (res === "stopped") {
    if (await waitForPidExit(state.pid, 4000)) return "stopped";
  }

  // Graceful HTTP shutdown failed or timed out; confirm there are no active sessions before forcing exit.
  const latestHealth = await getHealth(state.port);
  if (latestHealth?.ok && (latestHealth.activeSessions ?? 0) > 0) {
    return "busy";
  }

  try {
    process.kill(state.pid, "SIGTERM");
  } catch {
    // Ignore if already exited
  }
  if (await waitForPidExit(state.pid, 2500)) return "stopped";

  logDesktopEvent(
    "warn",
    `Failed to terminate outdated pump-daemon pid=${state.pid}; reusing it to prevent duplicate SQLite writers`,
  );
  return "still_alive";
}

function readDaemonState(): DaemonStateFile | null {
  try {
    const raw = fs.readFileSync(DAEMON_STATE_PATH, "utf8");
    return JSON.parse(raw) as DaemonStateFile;
  } catch {
    return null;
  }
}

function resolveDaemonScript(): string {
  const candidates = [
    path.resolve(app.getAppPath(), "../../packages/core/dist/daemon/cli.js"),
    path.resolve(process.resourcesPath, "dist/daemon/cli.js"),
    path.resolve(process.resourcesPath, "daemon/cli.js"),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return candidates[0]!;
}

async function ensureDetachedDaemon(): Promise<DaemonStateFile> {
  const scriptPath = resolveDaemonScript();
  const existing = readDaemonState();
  if (existing) {
    const health = await getHealth(existing.port);
    if (health?.ok) {
      let scriptMtime = 0;
      const distDir = path.dirname(scriptPath);
      for (const f of [
        scriptPath,
        path.join(distDir, "server.js"),
        path.resolve(distDir, "../collector/multiToolCollector.js"),
      ]) {
        try {
          scriptMtime = Math.max(scriptMtime, fs.statSync(f).mtimeMs);
        } catch {
          // ignore
        }
      }
      // If @pump/core was rebuilt after daemon started (or running an older daemon
      // without startedAt/shutdown support) and no sessions are active, cycle it.
      const isOutdatedDaemon =
        health.startedAt === undefined || scriptMtime > existing.startedAt;
      if (isOutdatedDaemon && (health.activeSessions ?? 0) === 0) {
        const stopStatus = await stopDaemonCleanly(existing);
        if (stopStatus !== "stopped") {
          // Never spawn a second daemon alongside a live one (causes SQLITE_BUSY).
          return existing;
        }
      } else {
        return existing;
      }
    }
  }

  // Also check if an orphaned daemon is still listening on the default port (e.g. after a previous
  // ungraceful restart) and stop it if idle so we never run two daemons against the same pump.db.
  const defaultPortHealth = await getHealth(DEFAULT_DAEMON_PORT);
  if (
    defaultPortHealth?.ok &&
    defaultPortHealth.pid &&
    (!existing || defaultPortHealth.pid !== existing.pid) &&
    (defaultPortHealth.activeSessions ?? 0) === 0
  ) {
    logDesktopEvent(
      "warn",
      `Stopping orphaned idle pump-daemon on default port ${DEFAULT_DAEMON_PORT} (pid=${defaultPortHealth.pid})`,
    );
    try {
      process.kill(defaultPortHealth.pid, "SIGTERM");
    } catch {
      // Ignore if already exited
    }
    await waitForPidExit(defaultPortHealth.pid, 2500);
  }

  // Remove stale daemon.json before spawning so we only match the freshly started daemon
  try {
    if (fs.existsSync(DAEMON_STATE_PATH)) {
      fs.unlinkSync(DAEMON_STATE_PATH);
    }
  } catch {
    // Ignore cleanup errors
  }

  fs.mkdirSync(PUMP_HOME, { recursive: true });
  const outFd = fs.openSync(DAEMON_LOG_PATH, "a");
  let spawnedPid: number | undefined;
  let spawnError: Error | null = null;
  try {
    const child = spawn(resolveDaemonNode(scriptPath), [scriptPath], {
      detached: true,
      stdio: ["ignore", outFd, outFd],
      windowsHide: true,
      env: {
        ...process.env,
        PUMP_HOME_DIR: PUMP_HOME,
      },
    });
    spawnedPid = child.pid;
    child.on("error", (err) => {
      spawnError = err;
    });
    child.unref();
  } finally {
    fs.closeSync(outFd);
  }

  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (spawnError) {
      throw new Error(
        `Failed to spawn detached pump-daemon (${scriptPath}): ${(spawnError as Error).message}`,
      );
    }
    const state = readDaemonState();
    if (
      state &&
      (!spawnedPid || state.pid === spawnedPid) &&
      (await getHealth(state.port))?.ok
    ) {
      return state;
    }
    await new Promise((r) => setTimeout(r, 120));
  }

  throw new Error(
    `Timed out waiting for detached pump-daemon to start (${scriptPath})`,
  );
}

async function getDaemonSocket(): Promise<WebSocket> {
  if (daemonWs && daemonWs.readyState === WebSocket.OPEN) {
    return daemonWs;
  }
  if (connectingPromise) return connectingPromise;

  connectingPromise = (async () => {
    const state = await ensureDetachedDaemon();
    const ws = new WebSocket(
      `ws://127.0.0.1:${state.port}?token=${encodeURIComponent(state.token)}`,
    );

    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", (err) => reject(err));
    });

    ws.on("message", (raw) => {
      let msg: RpcResponseEnvelope | RpcErrorEnvelope | DaemonBroadcast;
      try {
        msg = JSON.parse(raw.toString("utf8")) as
          | RpcResponseEnvelope
          | RpcErrorEnvelope
          | DaemonBroadcast;
      } catch {
        return;
      }

      if ("id" in msg) {
        const entry = pendingRpc.get(msg.id);
        if (!entry) return;
        pendingRpc.delete(msg.id);
        if (msg.ok) entry.resolve(msg.result);
        else entry.reject(new Error(msg.error.message));
      } else {
        safeSendToRenderer("pump:broadcast", msg);
      }
    });

    ws.on("close", () => {
      if (daemonWs === ws) {
        daemonWs = null;
      }
      for (const [id, entry] of pendingRpc.entries()) {
        entry.reject(new Error("Daemon connection closed"));
        pendingRpc.delete(id);
      }
    });

    daemonWs = ws;
    return ws;
  })();

  try {
    return await connectingPromise;
  } finally {
    connectingPromise = null;
  }
}

function resolveRepoRoot(): string | null {
  const candidates = [
    path.resolve(app.getAppPath(), "../.."),
    process.cwd(),
  ];
  for (const c of candidates) {
    if (
      fs.existsSync(path.join(c, "package.json")) &&
      fs.existsSync(path.join(c, "apps", "desktop", "package.json"))
    ) {
      return c;
    }
  }
  return null;
}

function resolveAppIcon(): string | undefined {
  const iconFile = process.platform === "win32" ? "icon.ico" : "icon.png";
  const candidates = [
    path.resolve(app.getAppPath(), "build", iconFile),
    path.resolve(process.resourcesPath, iconFile),
    path.resolve(process.resourcesPath, "build", iconFile),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return undefined;
}

// ── Window position / size / maximized persistence ───────────────────────
const WINDOW_STATE_PATH = path.join(PUMP_HOME, "window-state.json");

interface SavedWindowState {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized: boolean;
}

function readWindowState(): SavedWindowState | null {
  try {
    const raw = JSON.parse(fs.readFileSync(WINDOW_STATE_PATH, "utf8")) as Partial<SavedWindowState>;
    if (typeof raw.width !== "number" || typeof raw.height !== "number") return null;
    const state: SavedWindowState = {
      width: Math.max(1024, Math.round(raw.width)),
      height: Math.max(680, Math.round(raw.height)),
      maximized: raw.maximized === true,
    };
    if (typeof raw.x === "number" && typeof raw.y === "number") {
      // Only reuse the position if the window would still be reachable on a connected display.
      const rect = { x: Math.round(raw.x), y: Math.round(raw.y), width: state.width, height: state.height };
      const onScreen = screen.getAllDisplays().some((d) => {
        const wa = d.workArea;
        const ox = Math.min(rect.x + rect.width, wa.x + wa.width) - Math.max(rect.x, wa.x);
        const oy = Math.min(rect.y + rect.height, wa.y + wa.height) - Math.max(rect.y, wa.y);
        return ox >= 120 && oy >= 80;
      });
      if (onScreen) {
        state.x = rect.x;
        state.y = rect.y;
      }
    }
    return state;
  } catch {
    return null;
  }
}

function trackWindowState(win: BrowserWindow): void {
  let timer: NodeJS.Timeout | null = null;
  const save = (): void => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
    // Normal bounds = the restored size/position, even while maximized.
    const b = win.getNormalBounds();
    const state: SavedWindowState = {
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height,
      maximized: win.isMaximized(),
    };
    try {
      fs.mkdirSync(PUMP_HOME, { recursive: true });
      fs.writeFileSync(WINDOW_STATE_PATH, JSON.stringify(state, null, 2), "utf8");
    } catch {
      // ignore storage errors
    }
  };
  const saveSoon = (): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(save, 400);
  };
  win.on("resize", saveSoon);
  win.on("move", saveSoon);
  win.on("maximize", save);
  win.on("unmaximize", save);
  win.on("close", save);
}

function createWindow(): void {
  const appIcon = resolveAppIcon();
  const savedState = readWindowState();
  const preloadPath = path.join(__dirname, "preload.js");
  if (!fs.existsSync(preloadPath)) {
    logDesktopEvent("error", "Preload script missing at expected path", {
      preloadPath,
    });
  }
  mainWindow = new BrowserWindow({
    width: savedState?.width ?? 1440,
    height: savedState?.height ?? 920,
    ...(savedState?.x !== undefined && savedState.y !== undefined
      ? { x: savedState.x, y: savedState.y }
      : {}),
    // Shown on ready-to-show, so the first visible frame is the painted boot splash
    // (no blank window, no logo popping in) and a maximized window never flashes small.
    show: false,
    minWidth: 1024,
    minHeight: 680,
    backgroundColor: "#090b10",
    title: "Super Mega Pump",
    ...(appIcon ? { icon: appIcon } : {}),
    titleBarStyle: "hidden",
    autoHideMenuBar: true,
    ...(process.platform !== "darwin"
      ? {
          titleBarOverlay: {
            color: "#0b0f17",
            symbolColor: "#94a3b8",
            height: 38,
          },
        }
      : {}),
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
      spellcheck: true,
    },
  });

  {
    const win = mainWindow;
    let shown = false;
    const showOnce = (): void => {
      if (shown || win.isDestroyed()) return;
      shown = true;
      if (savedState?.maximized) win.maximize();
      win.show();
    };
    win.once("ready-to-show", showOnce);
    // Never leave the window hidden if ready-to-show is slow (e.g. dev server still starting).
    setTimeout(showOnce, 4000);
    trackWindowState(win);
  }

  mainWindow.webContents.on("preload-error", (_e, preloadFile, error) => {
    logDesktopEvent("error", "renderer:preload-error", {
      preloadFile,
      message: error?.message,
      stack: error?.stack,
    });
  });

  const applySmpWindowBranding = (win: BrowserWindow) => {
    if (appIcon) {
      try {
        win.setIcon(appIcon);
      } catch {
        // ignore
      }
    }
    if (process.platform === "win32") {
      try {
        const repoRoot = resolveRepoRoot();
        const winExe = repoRoot ? path.join(repoRoot, "SuperMegaPump.exe") : undefined;
        win.setAppDetails({
          appId: "com.supermegapump.desktop",
          ...(appIcon ? { appIconPath: appIcon, appIconIndex: 0 } : {}),
          ...(winExe && fs.existsSync(winExe)
            ? { relaunchCommand: `"${winExe}"`, relaunchDisplayName: "Super Mega Pump" }
            : { relaunchDisplayName: "Super Mega Pump" }),
        });
      } catch (err) {
        console.error("[desktop] setAppDetails failed:", err);
      }
    }
  };

  applySmpWindowBranding(mainWindow);

  // Spellcheck: enable the Chromium spellchecker and offer a native right-click
  // menu (suggestions, add to dictionary, clipboard actions) on editable fields.
  // Renderer-handled context menus (e.g. link menu) call preventDefault, which
  // suppresses this event, so they are unaffected.
  try {
    const ses = mainWindow.webContents.session;
    ses.setSpellCheckerEnabled(true);
    const available = ses.availableSpellCheckerLanguages;
    const wanted = [app.getLocale(), "en-US"].filter((l, i, a) => a.indexOf(l) === i);
    const langs = wanted.filter((l) => available.includes(l));
    if (langs.length > 0) ses.setSpellCheckerLanguages(langs);
  } catch (err) {
    console.error("[desktop] spellchecker setup failed:", err);
  }

  mainWindow.webContents.on("context-menu", (_event, params) => {
    const wc = mainWindow?.webContents;
    if (!wc) return;
    const hasSelection = params.selectionText.trim().length > 0;
    if (!params.isEditable && !hasSelection) return;

    const template: Electron.MenuItemConstructorOptions[] = [];
    const autoCorrectOn = readAllUiPrefs()["chat.autoCorrectSpelling"] === true;
    if (params.isEditable && params.misspelledWord) {
      if (params.dictionarySuggestions.length > 0) {
        for (const suggestion of params.dictionarySuggestions) {
          template.push({
            label: suggestion,
            click: () => wc.replaceMisspelling(suggestion),
          });
        }
      } else {
        template.push({ label: "No suggestions", enabled: false });
      }
      template.push({
        label: "Add to dictionary",
        click: () => wc.session.addWordToSpellCheckerDictionary(params.misspelledWord),
      });
      template.push({
        label: "Edit dictionary…",
        click: () => wc.send("pump:openSettings", { category: "dictionary" }),
      });
      template.push({ type: "separator" });
      template.push({
        label: "Auto-correct spelling errors",
        type: "checkbox",
        checked: autoCorrectOn,
        click: () => {
          writeUiPrefKey("chat.autoCorrectSpelling", !autoCorrectOn);
          wc.send("pump:chatPrefsChanged", { autoCorrectSpelling: !autoCorrectOn });
        },
      });
      template.push({ type: "separator" });
    }
    if (params.isEditable) {
      template.push(
        { role: "undo", enabled: params.editFlags.canUndo },
        { role: "redo", enabled: params.editFlags.canRedo },
        { type: "separator" },
        { role: "cut", enabled: params.editFlags.canCut },
      );
    }
    if (hasSelection && !params.isEditable) {
      template.push({
        label: "Quote in chat",
        click: () => wc.send("pump:quoteSelection", { text: params.selectionText }),
      });
    }
    template.push({ role: "copy", enabled: params.editFlags.canCopy });
    if (params.isEditable) {
      template.push(
        { role: "paste", enabled: params.editFlags.canPaste },
        { type: "separator" },
        { role: "selectAll", enabled: params.editFlags.canSelectAll },
      );
    }
    Menu.buildFromTemplate(template).popup({ window: mainWindow ?? undefined });
  });

  // Ensure any child browser popup opened via target="_blank" or window.open gets the SMP lightning P icon
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (!/^https?:\/\//i.test(url)) {
      return { action: "deny" };
    }
    return {
      action: "allow",
      overrideBrowserWindowOptions: {
        width: 1180,
        height: 820,
        backgroundColor: "#090b10",
        autoHideMenuBar: true,
        ...(appIcon ? { icon: appIcon } : {}),
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      },
    };
  });

  mainWindow.webContents.on("did-create-window", (childWin) => {
    applySmpWindowBranding(childWin);
  });

  mainWindow.webContents.on("console-message", (_e, level, message, line, sourceId) => {
    if (level >= 2) {
      console.error(`[renderer:${level}] ${message} (${sourceId}:${line})`);
    }
  });

  let loadRetryCount = 0;
  let loadRetryTimer: NodeJS.Timeout | null = null;

  const loadMainWindowContent = (win: BrowserWindow): void => {
    if (win.isDestroyed()) return;
    if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
      void win.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
    } else {
      void win.loadFile(
        path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`),
      );
    }
  };

  mainWindow.webContents.on("did-finish-load", () => {
    loadRetryCount = 0;
  });

  mainWindow.webContents.on(
    "did-fail-load",
    (_e, errorCode, errorDescription, validatedURL, isMainFrame) => {
      // -3 is ERR_ABORTED (normal during fast reload/redirect)
      if (errorCode === -3 || !isMainFrame) return;
      logDesktopEvent("error", "renderer:did-fail-load", {
        errorCode,
        errorDescription,
        validatedURL,
      });
      if (MAIN_WINDOW_VITE_DEV_SERVER_URL && loadRetryCount < 5 && !isQuitting) {
        loadRetryCount++;
        if (loadRetryTimer) clearTimeout(loadRetryTimer);
        loadRetryTimer = setTimeout(() => {
          loadRetryTimer = null;
          if (mainWindow && !mainWindow.isDestroyed() && !isQuitting) {
            loadMainWindowContent(mainWindow);
          }
        }, 800 * loadRetryCount);
      }
    },
  );

  mainWindow.webContents.on("render-process-gone", (_e, details) => {
    logDesktopEvent("error", "renderer:gone", details);
    if (details.reason === "clean-exit" || isQuitting) return;

    const now = Date.now();
    while (
      rendererCrashTimestamps.length > 0 &&
      now - rendererCrashTimestamps[0]! > 30_000
    ) {
      rendererCrashTimestamps.shift();
    }
    rendererCrashTimestamps.push(now);

    if (rendererCrashTimestamps.length <= 3) {
      logDesktopEvent(
        "warn",
        `Auto-recovering window after renderer crash (${details.reason}, attempt ${rendererCrashTimestamps.length}/3)`,
      );
      setTimeout(() => {
        if (isQuitting) return;
        if (mainWindow && !mainWindow.isDestroyed()) {
          loadMainWindowContent(mainWindow);
          if (!mainWindow.isVisible()) mainWindow.show();
        } else {
          createWindow();
        }
      }, 400);
    } else {
      const parentWin =
        mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
      const choice = parentWin
        ? dialog.showMessageBoxSync(parentWin, {
            type: "error",
            title: "Super Mega Pump",
            message: "The Super Mega Pump UI process crashed repeatedly.",
            detail: `Reason: ${details.reason} (exit code ${details.exitCode})\nCrash log: ${DESKTOP_CRASH_LOG_PATH}`,
            buttons: ["Reload Window", "Quit"],
            defaultId: 0,
            cancelId: 1,
          })
        : dialog.showMessageBoxSync({
            type: "error",
            title: "Super Mega Pump",
            message: "The Super Mega Pump UI process crashed repeatedly.",
            detail: `Reason: ${details.reason} (exit code ${details.exitCode})\nCrash log: ${DESKTOP_CRASH_LOG_PATH}`,
            buttons: ["Reload Window", "Quit"],
            defaultId: 0,
            cancelId: 1,
          });
      if (choice === 0) {
        rendererCrashTimestamps.length = 0;
        isRecreatingWindow = true;
        try {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.destroy();
          }
          createWindow();
        } finally {
          isRecreatingWindow = false;
        }
      } else {
        isQuitting = true;
        cleanupDesktopResources();
        app.exit(1);
      }
    }
  });

  mainWindow.on("unresponsive", () => {
    logDesktopEvent("warn", "mainWindow became unresponsive");
  });
  mainWindow.on("responsive", () => {
    logDesktopEvent("info", "mainWindow became responsive again");
  });

  loadMainWindowContent(mainWindow);

  const createdWin = mainWindow;
  createdWin.on("closed", () => {
    if (loadRetryTimer) {
      clearTimeout(loadRetryTimer);
      loadRetryTimer = null;
    }
    if (mainWindow === createdWin) {
      mainWindow = null;
    }
  });
}

function ensureWindowOnVisibleDisplay(win: BrowserWindow): void {
  try {
    const bounds = win.getBounds();
    const displays = screen.getAllDisplays();
    const isVisibleOnAny = displays.some((d) => {
      const wa = d.workArea;
      const overlapX = Math.max(
        0,
        Math.min(bounds.x + bounds.width, wa.x + wa.width) - Math.max(bounds.x, wa.x),
      );
      const overlapY = Math.max(
        0,
        Math.min(bounds.y + bounds.height, wa.y + wa.height) - Math.max(bounds.y, wa.y),
      );
      return overlapX >= 80 && overlapY >= 60;
    });
    if (!isVisibleOnAny) {
      const primary = screen.getPrimaryDisplay().workArea;
      const width = Math.min(bounds.width || 1440, primary.width);
      const height = Math.min(bounds.height || 920, primary.height);
      const x = Math.round(primary.x + (primary.width - width) / 2);
      const y = Math.round(primary.y + (primary.height - height) / 2);
      win.setBounds({ x, y, width, height });
    }
  } catch {
    // ignore display query failures
  }
}

function focusOrRecreateMainWindow(): "focused" | "recreated" {
  if (!mainWindow || mainWindow.isDestroyed()) {
    logDesktopEvent("warn", "Main window missing on focus request; recreating window");
    Menu.setApplicationMenu(null);
    createWindow();
    return "recreated";
  }
  ensureWindowOnVisibleDisplay(mainWindow);
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();
  mainWindow.moveTop?.();
  mainWindow.focus();
  return "focused";
}

function cleanupDesktopStateFile(): void {
  try {
    if (!fs.existsSync(DESKTOP_STATE_PATH)) return;
    const raw = fs.readFileSync(DESKTOP_STATE_PATH, "utf8");
    const parsed = JSON.parse(raw) as Partial<DesktopStateFile>;
    if (parsed.pid === process.pid) {
      fs.unlinkSync(DESKTOP_STATE_PATH);
    }
  } catch {
    // ignore cleanup errors
  }
}

function cleanupDesktopResources(): void {
  if (relaunchStatusInterval) {
    clearInterval(relaunchStatusInterval);
    relaunchStatusInterval = null;
  }
  stopNativeSpeechProc();
  if (daemonWs) {
    try {
      daemonWs.close();
    } catch {
      // ignore
    }
    daemonWs = null;
  }
  if (controlServer) {
    try {
      controlServer.closeAllConnections?.();
      controlServer.close();
    } catch {
      // ignore
    }
    controlServer = null;
  }
  cleanupDesktopStateFile();
}

function getViteDevPort(): number | null {
  if (!MAIN_WINDOW_VITE_DEV_SERVER_URL) return null;
  try {
    const parsed = new URL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
    const port = Number.parseInt(parsed.port, 10);
    return Number.isFinite(port) && port > 0 ? port : null;
  } catch {
    return null;
  }
}

function startDesktopControlServer(): Promise<void> {
  if (controlServer) return Promise.resolve();
  const controlToken = crypto.randomBytes(24).toString("hex");

  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      if (req.url === "/health" && req.method === "GET") {
        const hasWindow = Boolean(mainWindow && !mainWindow.isDestroyed());
        const windowVisible = Boolean(
          hasWindow && mainWindow?.isVisible() && !mainWindow?.isMinimized(),
        );
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            pid: process.pid,
            hasWindow,
            windowVisible,
            startedAt: DESKTOP_BOOTED_AT,
          }),
        );
        return;
      }

      if (req.url === "/focus" && req.method === "POST") {
        const auth = req.headers.authorization;
        const provided = auth?.startsWith("Bearer ") ? auth.slice(7) : null;
        if (!timingSafeTokenEqual(provided, controlToken)) {
          res.writeHead(401);
          res.end();
          return;
        }
        const action = focusOrRecreateMainWindow();
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, action }));
        return;
      }

      if (req.url === "/quit" && req.method === "POST") {
        const auth = req.headers.authorization;
        const provided = auth?.startsWith("Bearer ") ? auth.slice(7) : null;
        if (!timingSafeTokenEqual(provided, controlToken)) {
          res.writeHead(401);
          res.end();
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        isQuitting = true;
        setTimeout(() => {
          cleanupDesktopResources();
          app.exit(0);
        }, 50);
        return;
      }

      res.writeHead(404);
      res.end();
    });

    srv.on("error", (err) => {
      logDesktopEvent("warn", "Failed to start desktop control server", err);
      resolve();
    });

    srv.listen(0, "127.0.0.1", () => {
      controlServer = srv;
      const addr = srv.address();
      const controlPort = addr && typeof addr === "object" ? addr.port : 0;
      if (controlPort > 0) {
        const state: DesktopStateFile = {
          pid: process.pid,
          parentPid: process.ppid,
          controlPort,
          token: controlToken,
          vitePort: getViteDevPort(),
          startedAt: DESKTOP_BOOTED_AT,
          repoRoot: resolveRepoRoot(),
          packaged: app.isPackaged,
        };
        try {
          fs.mkdirSync(PUMP_HOME, { recursive: true });
          const tmpPath = `${DESKTOP_STATE_PATH}.${process.pid}.tmp`;
          fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), "utf8");
          fs.renameSync(tmpPath, DESKTOP_STATE_PATH);
        } catch (err) {
          logDesktopEvent("warn", "Failed to write desktop.json", err);
        }
      }
      resolve();
    });
  });
}

if (process.platform === "win32") {
  app.setAppUserModelId("com.supermegapump.desktop");
}

const gotSingleLock = app.requestSingleInstanceLock();
if (!gotSingleLock) {
  app.exit(0);
} else {
  app.on("second-instance", () => {
    if (!app.isReady() || isQuitting) return;
    focusOrRecreateMainWindow();
  });
}

app.whenReady().then(async () => {
  if (!gotSingleLock) return;
  ipcMain.handle(
    "pump:rpc",
    async (_event, method: DaemonMethod, params: unknown) => {
      // Direct local-FS fast-path (<2ms, immune to daemon background load)
      if (method === "fs.listDir" && params && typeof params === "object") {
        const p = params as { projectId?: string; relativePath?: string };
        const cachedRoot = p.projectId ? projectRootById.get(p.projectId) : undefined;
        if (cachedRoot) {
          return localListDir(cachedRoot, p.relativePath);
        }
      } else if (method === "fs.readFile" && params && typeof params === "object") {
        const p = params as { projectId?: string; relativePath?: string };
        const cachedRoot = p.projectId ? projectRootById.get(p.projectId) : undefined;
        if (cachedRoot && p.projectId && typeof p.relativePath === "string") {
          return localReadFile(p.projectId, cachedRoot, p.relativePath);
        }
      } else if (method === "fs.writeFile" && params && typeof params === "object") {
        const p = params as {
          projectId?: string;
          relativePath?: string;
          content?: string;
        };
        const cachedRoot = p.projectId ? projectRootById.get(p.projectId) : undefined;
        if (
          cachedRoot &&
          typeof p.relativePath === "string" &&
          typeof p.content === "string"
        ) {
          return localWriteFile(cachedRoot, p.relativePath, p.content);
        }
      }

      const callDaemonOnce = async (): Promise<unknown> => {
        const ws = await getDaemonSocket();
        const id = crypto.randomUUID();
        return new Promise<unknown>((resolve, reject) => {
          pendingRpc.set(id, { resolve, reject });
          try {
            ws.send(JSON.stringify({ id, method, params }));
          } catch (err) {
            pendingRpc.delete(id);
            reject(err);
          }
        });
      };

      let result: unknown;
      try {
        result = await callDaemonOnce();
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("Daemon connection closed") || msg.includes("not open")) {
          result = await callDaemonOnce();
        } else {
          throw err;
        }
      }

      // Keep projectRootById warm from daemon project responses
      if (method === "projects.list" && Array.isArray(result)) {
        for (const proj of result as Array<{ id?: string; rootPath?: string }>) {
          if (proj?.id && proj?.rootPath) {
            projectRootById.set(proj.id, proj.rootPath);
          }
        }
      } else if (
        method === "projects.add" &&
        result &&
        typeof result === "object"
      ) {
        const proj = result as { id?: string; rootPath?: string };
        if (proj.id && proj.rootPath) {
          projectRootById.set(proj.id, proj.rootPath);
        }
      } else if (
        method === "fs.listDir" &&
        params &&
        typeof params === "object" &&
        result &&
        typeof result === "object"
      ) {
        const p = params as { projectId?: string };
        const r = result as { rootPath?: string };
        if (p.projectId && r.rootPath) {
          projectRootById.set(p.projectId, r.rootPath);
        }
      }

      return result;
    },
  );

  ipcMain.handle("pump:selectDirectory", async () => {
    const win = mainWindow ?? BrowserWindow.getFocusedWindow();
    const opts: Electron.OpenDialogOptions = {
      properties: ["openDirectory"],
      title: "Select Project Folder",
    };
    const res = win
      ? await dialog.showOpenDialog(win, opts)
      : await dialog.showOpenDialog(opts);
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0] ?? null;
  });

  ipcMain.handle("pump:selectImportFile", async () => {
    const win = mainWindow ?? BrowserWindow.getFocusedWindow();
    const opts: Electron.OpenDialogOptions = {
      properties: ["openFile"],
      title: "Select ChatGPT Export (.zip or conversations.json)",
      filters: [
        { name: "ChatGPT Export", extensions: ["zip", "json"] },
        { name: "All Files", extensions: ["*"] },
      ],
    };
    const res = win
      ? await dialog.showOpenDialog(win, opts)
      : await dialog.showOpenDialog(opts);
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0] ?? null;
  });

function getRelaunchStatus(): { needed: boolean; reason: string | null } {
  const repoRoot = resolveRepoRoot();
  if (!repoRoot) return { needed: false, reason: null };

  const statMtime = (rel: string): number => {
    try {
      return fs.statSync(path.join(repoRoot, rel)).mtimeMs;
    } catch {
      return 0;
    }
  };

  const daemonState = readDaemonState();
  const daemonStartedAt = daemonState?.startedAt ?? DESKTOP_BOOTED_AT;
  const daemonFiles = [
    "packages/core/dist/daemon/cli.js",
    "packages/core/dist/daemon/server.js",
    "packages/core/dist/daemon/sessionRunner.js",
    "packages/core/dist/collector/multiToolCollector.js",
    "packages/shared/dist/index.js",
  ];
  for (const f of daemonFiles) {
    const mtime = statMtime(f);
    if (mtime > daemonStartedAt + 1000) {
      return { needed: true, reason: `Daemon rebuilt (${path.basename(f)})` };
    }
  }

  const desktopFiles = [
    "apps/desktop/src/main.ts",
    "apps/desktop/src/preload.ts",
    "packages/core/src/daemon/server.ts",
    "packages/core/src/daemon/sessionRunner.ts",
    "packages/core/src/collector/multiToolCollector.ts",
    "packages/shared/src/protocol.ts",
    "packages/shared/src/types.ts",
  ];
  for (const f of desktopFiles) {
    const mtime = statMtime(f);
    if (mtime > DESKTOP_BOOTED_AT + 1000) {
      return { needed: true, reason: `SMP updated (${path.basename(f)})` };
    }
  }

  return { needed: false, reason: null };
}

async function relaunchDesktopApp(): Promise<{ ok: boolean }> {
  isQuitting = true;

  // Gracefully stop the detached daemon when idle so the relaunched app boots the fresh build.
  // If active AI sessions are running, leave the daemon untouched so sessions are never disrupted.
  const existing = readDaemonState();
  if (existing) {
    await stopDaemonCleanly(existing);
  }

  const repoRoot = resolveRepoRoot();
  // Strip inherited pnpm/npm lifecycle env vars so the relaunched process starts cleanly from repoRoot
  const cleanEnv: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (
      k === "INIT_CWD" ||
      k.startsWith("npm_") ||
      k.startsWith("PNPM_")
    ) {
      continue;
    }
    cleanEnv[k] = v;
  }

  if (app.isPackaged) {
    app.relaunch();
  } else if (repoRoot) {
    const winExe = path.join(repoRoot, "SuperMegaPump.exe");
    if (process.platform === "win32" && fs.existsSync(winExe)) {
      // Spawn via WMI Win32_Process.Create so the relaunched process runs under WmiPrvSE.exe,
      // completely outside Electron / Electron Forge's process tree and Job Object.
      // Pass --relaunch --wait-pid so the launcher waits for this process & port 5197 to exit
      // cleanly (and force-cleans a stalled Forge/Electron tree if it hangs past the grace period).
      const cmdLine = `"${winExe}" --relaunch --wait-pid ${process.pid}`;
      const psScript = `$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = '${cmdLine.replace(/'/g, "''")}'; CurrentDirectory = '${repoRoot.replace(/'/g, "''")}' }; Write-Output $r.ReturnValue`;
      const psExe = path.join(
        process.env.SystemRoot || "C:\\Windows",
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
      );
      await new Promise<void>((resolve) => {
        const proc = spawn(
          psExe,
          ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", psScript],
          { cwd: repoRoot, env: cleanEnv, stdio: "ignore", windowsHide: true },
        );
        const timer = setTimeout(resolve, 2500);
        proc.once("close", () => {
          clearTimeout(timer);
          resolve();
        });
        proc.once("error", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    } else if (process.platform === "win32") {
      const cmdLine = `powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -Command "Start-Sleep -Milliseconds 1800; Set-Location '${repoRoot.replace(/'/g, "''")}'; pnpm --filter @pump/desktop start"`;
      const psScript = `$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = '${cmdLine.replace(/'/g, "''")}'; CurrentDirectory = '${repoRoot.replace(/'/g, "''")}' }; Write-Output $r.ReturnValue`;
      const psExe = path.join(
        process.env.SystemRoot || "C:\\Windows",
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
      );
      await new Promise<void>((resolve) => {
        const proc = spawn(
          psExe,
          ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", psScript],
          { cwd: repoRoot, env: cleanEnv, stdio: "ignore", windowsHide: true },
        );
        const timer = setTimeout(resolve, 2500);
        proc.once("close", () => {
          clearTimeout(timer);
          resolve();
        });
        proc.once("error", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    } else {
      spawn(
        "sh",
        [
          "-c",
          `sleep 1.2 && cd "${repoRoot}" && pnpm --filter @pump/desktop start`,
        ],
        {
          cwd: repoRoot,
          env: cleanEnv,
          detached: true,
          stdio: "ignore",
        },
      ).unref();
    }
  } else {
    app.relaunch();
  }

  setTimeout(() => {
    cleanupDesktopResources();
    for (const win of BrowserWindow.getAllWindows()) {
      try {
        if (!win.isDestroyed()) win.destroy();
      } catch {
        // ignore
      }
    }
    app.exit(0);
  }, 150);
  return { ok: true };
}

  ipcMain.handle("pump:readUiPref", (_event, key: string) => {
    const all = readAllUiPrefs();
    return Object.prototype.hasOwnProperty.call(all, key) ? all[key] : null;
  });
  ipcMain.handle("pump:writeUiPref", (_event, key: string, value: unknown) => {
    writeUiPrefKey(key, value);
    return { ok: true };
  });
  // Custom spellchecker dictionary (words added via "Add to dictionary").
  ipcMain.handle("pump:dictionaryList", async (event) => {
    try {
      const words = await event.sender.session.listWordsInSpellCheckerDictionary();
      return [...words].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
    } catch {
      return [];
    }
  });
  ipcMain.handle("pump:dictionaryAdd", (event, word: unknown) => {
    if (typeof word !== "string" || !word.trim()) return { ok: false };
    return { ok: event.sender.session.addWordToSpellCheckerDictionary(word.trim()) };
  });
  ipcMain.handle("pump:dictionaryRemove", (event, word: unknown) => {
    if (typeof word !== "string" || !word) return { ok: false };
    return { ok: event.sender.session.removeWordFromSpellCheckerDictionary(word) };
  });
  ipcMain.handle("pump:readImageDataUrl", async (_event, filePath: string) => {
    try {
      if (typeof filePath !== "string" || !filePath.trim()) return null;
      const ext = path.extname(filePath).toLowerCase();
      const mimeMap: Record<string, string> = {
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".webp": "image/webp",
        ".gif": "image/gif",
        ".bmp": "image/bmp",
      };
      const mime = mimeMap[ext];
      if (!mime) return null;
      const stat = await fs.promises.stat(filePath);
      if (!stat.isFile() || stat.size > 20 * 1024 * 1024) return null;
      const buf = await fs.promises.readFile(filePath);
      return `data:${mime};base64,${buf.toString("base64")}`;
    } catch {
      return null;
    }
  });

  ipcMain.handle("pump:getRelaunchStatus", () => getRelaunchStatus());
  ipcMain.handle("pump:relaunch", () => relaunchDesktopApp());
  ipcMain.handle(
    "pump:openLink",
    async (_event, url: string, mode: "external" | "popup") => {
      if (typeof url !== "string" || !/^https?:\/\//i.test(url)) {
        return { ok: false };
      }
      if (mode === "external") {
        await shell.openExternal(url);
        return { ok: true };
      }
      const appIcon = resolveAppIcon();
      const popup = new BrowserWindow({
        width: 1180,
        height: 820,
        backgroundColor: "#090b10",
        autoHideMenuBar: true,
        ...(appIcon ? { icon: appIcon } : {}),
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      if (process.platform === "win32") {
        try {
          const repoRoot = resolveRepoRoot();
          const winExe = repoRoot ? path.join(repoRoot, "SuperMegaPump.exe") : undefined;
          popup.setAppDetails({
            appId: "com.supermegapump.desktop",
            ...(appIcon ? { appIconPath: appIcon, appIconIndex: 0 } : {}),
            ...(winExe && fs.existsSync(winExe)
              ? { relaunchCommand: `"${winExe}"`, relaunchDisplayName: "Super Mega Pump" }
              : { relaunchDisplayName: "Super Mega Pump" }),
          });
        } catch {
          // ignore
        }
      }
      void popup.loadURL(url);
      return { ok: true };
    },
  );
  ipcMain.handle(
    "pump:openPath",
    async (
      _event,
      rootPath: string,
      relativePath: string,
      action: "open" | "openWith" | "reveal",
    ) => {
      try {
        if (typeof rootPath !== "string" || !rootPath.trim()) return { ok: false };
        const root = path.resolve(rootPath);
        const target = path.resolve(root, typeof relativePath === "string" ? relativePath : "");
        // Keep the target inside the project root (no ../ escapes).
        const rel = path.relative(root, target);
        if (rel.startsWith("..") || path.isAbsolute(rel)) {
          return { ok: false, error: "Path is outside the project." };
        }
        if (!fs.existsSync(target)) return { ok: false, error: "Path does not exist." };

        if (action === "reveal") {
          if (fs.statSync(target).isDirectory()) {
            const err = await shell.openPath(target);
            return err ? { ok: false, error: err } : { ok: true };
          }
          shell.showItemInFolder(target);
          return { ok: true };
        }
        if (action === "openWith") {
          if (process.platform === "win32") {
            // Windows "Open with" chooser dialog.
            spawn("rundll32.exe", ["shell32.dll,OpenAs_RunDLL", target], {
              detached: true,
              stdio: "ignore",
              windowsHide: false,
            }).unref();
            return { ok: true };
          }
          // No portable chooser elsewhere; fall back to the default app.
        }
        const err = await shell.openPath(target);
        return err ? { ok: false, error: err } : { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
  );
  ipcMain.handle("pump:speechStart", () => startNativeSpeechProc());
  ipcMain.handle("pump:speechStop", () => {
    stopNativeSpeechProc();
    return { ok: true };
  });

  let lastRelaunchSig = "";
  relaunchStatusInterval = setInterval(() => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const status = getRelaunchStatus();
    const sig = `${status.needed}:${status.reason ?? ""}`;
    if (sig !== lastRelaunchSig) {
      lastRelaunchSig = sig;
      safeSendToRenderer("pump:relaunchStatus", status);
    }
  }, 4000);

  // Connect to or spawn detached daemon in background
  void getDaemonSocket().catch((err) => {
    logDesktopEvent("error", "failed to connect to pump-daemon", err);
  });

  Menu.setApplicationMenu(null);
  createWindow();
  await startDesktopControlServer();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      Menu.setApplicationMenu(null);
      createWindow();
    }
  });
}).catch((err) => {
  logDesktopEvent("error", "fatal error during app.whenReady", err);
  cleanupDesktopResources();
  app.exit(1);
});

// Intentionally keep detached pump-daemon running when Electron closes so
// active AI sessions are never disturbed during desktop restarts/updates.
app.on("before-quit", () => {
  isQuitting = true;
  cleanupDesktopResources();
});

app.on("window-all-closed", () => {
  if (isRecreatingWindow) return;
  isQuitting = true;
  cleanupDesktopResources();
  if (process.platform !== "darwin") {
    app.quit();
    // Fail-safe: on Windows, Chromium/Dawn teardown can occasionally hang after all
    // windows close, leaving a headless electron.exe holding Electron Forge & port 5197.
    const forceExitTimer = setTimeout(() => {
      logDesktopEvent(
        "warn",
        "app.quit() did not terminate within 2500ms after window-all-closed; forcing app.exit(0)",
      );
      app.exit(0);
    }, 2500);
    forceExitTimer.unref();
  }
});
