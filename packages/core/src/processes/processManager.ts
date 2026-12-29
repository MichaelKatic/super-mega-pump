import { execFile, spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import type {
  ManagedProcess,
  ProcessCategory,
  RunnerKind,
} from "@pump/shared";
import { detectRunnerKindFromCommand } from "./runnerDetector.js";

interface InternalProcessEntry {
  meta: ManagedProcess;
  child?: ChildProcess;
  logs: string[];
  logSizeBytes: number;
  manuallyStopped: boolean;
  readyTimer?: NodeJS.Timeout;
}

const MAX_LOG_BYTES = 256 * 1024;
const MAX_AGENT_HISTORY = 500;
/** Output that means a server finished starting (in addition to printing a localhost URL). */
const READY_REGEX =
  /(listening|ready|started|serving|running at|compiled successfully|server is up|local:)/i;
const READY_FALLBACK_MS = 8000;
const URL_REGEX = /https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0):\d{2,5}[^\s"'`)]*/gi;

function killProcessTree(pid: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 2000);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    if (process.platform === "win32") {
      execFile(
        "taskkill",
        ["/PID", String(pid), "/T", "/F"],
        { windowsHide: true },
        () => done(),
      );
      return;
    }
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        // Ignore already dead
      }
    }
    setTimeout(done, 300);
  });
}

function classifyAgentCommand(cmdLine: string): ProcessCategory {
  const lower = cmdLine.toLowerCase();
  if (
    /\b(dev|serve|start|runserver|uvicorn|vite|next dev|compose up|nodemon|watch)\b/.test(
      lower,
    )
  ) {
    return "server";
  }
  if (/\b(test|vitest|jest|pytest|mocha|playwright|typecheck|lint)\b/.test(lower)) {
    return "test";
  }
  if (/\b(build|compile|package|bundle)\b/.test(lower)) {
    return "build";
  }
  return "other";
}

export class ProcessManager {
  private readonly entries = new Map<string, InternalProcessEntry>();
  private readonly activeAgentCmdByToolId = new Map<string, string>();

  constructor(
    private readonly emitUpdated: (proc: ManagedProcess) => void,
    private readonly emitLog: (data: {
      processId: string;
      chunk: string;
      stream: "stdout" | "stderr";
    }) => void,
  ) {}

  private appendLog(
    entry: InternalProcessEntry,
    chunk: string,
    stream: "stdout" | "stderr",
  ): void {
    entry.logs.push(chunk);
    entry.logSizeBytes += Buffer.byteLength(chunk, "utf8");
    while (entry.logSizeBytes > MAX_LOG_BYTES && entry.logs.length > 1) {
      const removed = entry.logs.shift()!;
      entry.logSizeBytes -= Buffer.byteLength(removed, "utf8");
    }

    if (
      !entry.meta.ready &&
      entry.meta.status === "running" &&
      READY_REGEX.test(chunk)
    ) {
      entry.meta.ready = true;
      this.emitUpdated({ ...entry.meta });
    }

    const matches = chunk.match(URL_REGEX);
    if (matches) {
      let changed = false;
      for (const rawUrl of matches) {
        const normalized = rawUrl.replace("0.0.0.0", "localhost");
        if (!entry.meta.urls.includes(normalized)) {
          entry.meta.urls = [...entry.meta.urls, normalized];
          changed = true;
        }
      }
      if (entry.meta.status === "running") entry.meta.ready = true;
      if (changed) {
        this.emitUpdated({ ...entry.meta });
      }
    }

    this.emitLog({ processId: entry.meta.id, chunk, stream });
  }

  list(projectId?: string): ManagedProcess[] {
    const list = Array.from(this.entries.values())
      .map((e) => ({ ...e.meta }))
      .filter((p) => (!projectId ? true : p.projectId === projectId));

    list.sort((a, b) => {
      if (a.status === "running" && b.status !== "running") return -1;
      if (a.status !== "running" && b.status === "running") return 1;
      return b.startedAt - a.startedAt;
    });
    return list;
  }

  getLogs(processId: string): { process: ManagedProcess; logs: string } {
    const entry = this.entries.get(processId);
    if (!entry) {
      throw new Error(`Process not found: ${processId}`);
    }
    return {
      process: { ...entry.meta },
      logs: entry.logs.join(""),
    };
  }

  start(options: {
    projectId: string;
    cwd: string;
    command: string;
    args?: string[];
    label?: string;
    runnerKind?: RunnerKind;
    category?: ProcessCategory;
    sessionId?: string | null;
    sessionTitle?: string | null;
    /** Run through the shell (compound commands restored from an AI command). */
    shell?: boolean;
  }): ManagedProcess {
    const id = crypto.randomUUID();
    const args = options.args ?? [];
    const commandLine = [options.command, ...args].join(" ").trim();
    const runnerKind =
      options.runnerKind ?? detectRunnerKindFromCommand(commandLine);
    const category = options.category ?? classifyAgentCommand(commandLine);

    const isWin = process.platform === "win32";
    const baseCmd = options.command.toLowerCase();
    const needsWinShell =
      isWin &&
      (baseCmd === "npm" ||
        baseCmd === "pnpm" ||
        baseCmd === "yarn" ||
        baseCmd === "npx" ||
        baseCmd.endsWith(".cmd") ||
        baseCmd.endsWith(".bat") ||
        baseCmd.endsWith(".ps1"));

    const child = spawn(options.command, args, {
      cwd: options.cwd,
      shell: options.shell || needsWinShell,
      detached: !isWin,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      env: { ...process.env, FORCE_COLOR: "0" },
    });

    const meta: ManagedProcess = {
      id,
      projectId: options.projectId,
      sessionId: options.sessionId ?? null,
      sessionTitle: options.sessionTitle ?? null,
      label: options.label ?? commandLine,
      command: options.command,
      args,
      commandLine,
      cwd: options.cwd,
      runnerKind,
      category,
      origin: "shortcut",
      pid: child.pid ?? null,
      status: "running",
      exitCode: null,
      urls: [],
      ready: false,
      startedAt: Date.now(),
      stoppedAt: null,
    };

    const entry: InternalProcessEntry = {
      meta,
      child,
      logs: [],
      logSizeBytes: 0,
      manuallyStopped: false,
    };
    this.entries.set(id, entry);
    this.emitUpdated({ ...meta });

    // Servers that print nothing recognizable are treated as ready once they have stayed up.
    entry.readyTimer = setTimeout(() => {
      if (entry.meta.status === "running" && !entry.meta.ready) {
        entry.meta.ready = true;
        this.emitUpdated({ ...entry.meta });
      }
    }, READY_FALLBACK_MS);

    child.stdout?.on("data", (buf: Buffer) => {
      this.appendLog(entry, buf.toString("utf8"), "stdout");
    });

    child.stderr?.on("data", (buf: Buffer) => {
      this.appendLog(entry, buf.toString("utf8"), "stderr");
    });

    child.on("error", (err) => {
      if (entry.readyTimer) clearTimeout(entry.readyTimer);
      this.appendLog(entry, `\n[error] ${err.message}\n`, "stderr");
      entry.meta.status = "failed";
      entry.meta.stoppedAt = Date.now();
      this.emitUpdated({ ...entry.meta });
    });

    child.on("close", (code) => {
      if (entry.readyTimer) clearTimeout(entry.readyTimer);
      entry.meta.ready = false;
      entry.meta.exitCode = code;
      entry.meta.stoppedAt = Date.now();
      entry.meta.status = entry.manuallyStopped
        ? "stopped"
        : code === 0
          ? "exited"
          : "failed";
      this.emitUpdated({ ...entry.meta });
    });

    return { ...meta };
  }

  async stop(processId: string): Promise<ManagedProcess> {
    const entry = this.entries.get(processId);
    if (!entry) {
      throw new Error(`Process not found: ${processId}`);
    }
    entry.manuallyStopped = true;
    const waitClose =
      entry.child && entry.meta.status === "running"
        ? new Promise<void>((resolve) => {
            const t = setTimeout(resolve, 1500);
            entry.child!.once("close", () => {
              clearTimeout(t);
              resolve();
            });
          })
        : Promise.resolve();

    if (entry.meta.pid && entry.meta.status === "running") {
      if (entry.child && !entry.child.killed) {
        try {
          entry.child.kill("SIGKILL");
        } catch {
          // Ignore already exited
        }
      }
      await killProcessTree(entry.meta.pid);
    }
    await waitClose;

    entry.meta.status = "stopped";
    entry.meta.stoppedAt = Date.now();
    const snapshot = { ...entry.meta };
    this.emitUpdated(snapshot);
    return snapshot;
  }

  async restart(processId: string): Promise<ManagedProcess> {
    const entry = this.entries.get(processId);
    if (!entry) {
      throw new Error(`Process not found: ${processId}`);
    }
    if (entry.meta.status === "running") {
      await this.stop(processId);
    }
    return this.start({
      projectId: entry.meta.projectId,
      cwd: entry.meta.cwd,
      command: entry.meta.command,
      args: entry.meta.args,
      label: entry.meta.label,
      runnerKind: entry.meta.runnerKind,
      category: entry.meta.category,
      sessionId: entry.meta.sessionId,
      sessionTitle: entry.meta.sessionTitle,
      shell: entry.meta.origin === "chat_agent",
    });
  }

  clearExited(projectId?: string): void {
    for (const [id, entry] of this.entries.entries()) {
      if (
        entry.meta.status !== "running" &&
        // The AI command history is cleared by age, not by the Servers tab's clear button.
        (entry.meta.origin === "shortcut" || entry.meta.category === "server") &&
        (!projectId || entry.meta.projectId === projectId)
      ) {
        this.entries.delete(id);
      }
    }
  }

  /**
   * Called by SessionRunner when a chat invokes Bash/PowerShell tool_use.
   * Tracks server/test/build commands run by different chats in real time.
   */
  recordChatToolStart(input: {
    toolId: string;
    projectId: string;
    sessionId: string;
    sessionTitle: string;
    cwd: string;
    commandLine: string;
  }): void {
    const cmdLine = input.commandLine.trim();
    if (!cmdLine) return;
    const category = classifyAgentCommand(cmdLine);
    const runnerKind = detectRunnerKindFromCommand(cmdLine);
    const parts = cmdLine.split(/\s+/);
    const id = `agent-${input.toolId || crypto.randomUUID()}`;
    const meta: ManagedProcess = {
      id,
      projectId: input.projectId,
      sessionId: input.sessionId,
      sessionTitle: input.sessionTitle,
      label: cmdLine.slice(0, 64),
      command: parts[0] ?? cmdLine,
      args: parts.slice(1),
      commandLine: cmdLine,
      cwd: input.cwd,
      runnerKind,
      category,
      origin: "chat_agent",
      pid: null,
      status: "running",
      exitCode: null,
      urls: [],
      ready: true,
      startedAt: Date.now(),
      stoppedAt: null,
    };

    const entry: InternalProcessEntry = {
      meta,
      logs: [`[chat: ${input.sessionTitle}] $ ${cmdLine}\n`],
      logSizeBytes: cmdLine.length + 32,
      manuallyStopped: false,
    };

    this.entries.set(id, entry);
    this.trimAgentHistory();
    if (input.toolId) {
      this.activeAgentCmdByToolId.set(input.toolId, id);
    }
    this.emitUpdated({ ...meta });
  }

  /** Keeps the AI command history bounded; the oldest finished entries go first. */
  private trimAgentHistory(): void {
    const finished = Array.from(this.entries.values())
      .filter((e) => e.meta.origin === "chat_agent" && e.meta.status !== "running")
      .sort((a, b) => a.meta.startedAt - b.meta.startedAt);
    let excess = finished.length - MAX_AGENT_HISTORY;
    for (const e of finished) {
      if (excess-- <= 0) break;
      this.entries.delete(e.meta.id);
    }
  }

  recordChatToolFinish(input: {
    toolId: string;
    isError: boolean;
    output: string;
  }): void {
    const procId = this.activeAgentCmdByToolId.get(input.toolId);
    if (!procId) return;
    this.activeAgentCmdByToolId.delete(input.toolId);

    const entry = this.entries.get(procId);
    if (!entry) return;

    if (input.output) {
      this.appendLog(entry, input.output + "\n", input.isError ? "stderr" : "stdout");
    }

    const looksDetachedBg =
      /(&\s*$|nohup\b|Start-Process\b|Started background)/i.test(
        entry.meta.commandLine,
      );

    if (!looksDetachedBg) {
      entry.meta.status = input.isError ? "failed" : "exited";
      entry.meta.exitCode = input.isError ? 1 : 0;
      entry.meta.stoppedAt = Date.now();
      this.emitUpdated({ ...entry.meta });
    }
  }

  finishAllForSession(sessionId: string): void {
    for (const entry of this.entries.values()) {
      if (
        entry.meta.origin === "chat_agent" &&
        entry.meta.sessionId === sessionId &&
        entry.meta.status === "running"
      ) {
        entry.meta.status = "exited";
        entry.meta.stoppedAt = Date.now();
        this.emitUpdated({ ...entry.meta });
      }
    }
  }

  async stopAll(): Promise<void> {
    const running = Array.from(this.entries.values()).filter(
      (e) => e.meta.origin === "shortcut" && e.meta.status === "running",
    );
    await Promise.all(running.map((e) => this.stop(e.meta.id)));
  }
}
