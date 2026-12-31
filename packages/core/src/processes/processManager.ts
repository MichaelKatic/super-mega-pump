import { execFile, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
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
  /** Bytes of a background command's output file already read into `logs`. */
  outputOffset?: number;
  /** True once the background command's output file has been observed on disk. */
  bgFileSeen?: boolean;
  /** Timestamp when the background output file was first missing on disk. */
  bgMissingSince?: number;
}

const MAX_LOG_BYTES = 256 * 1024;
const MAX_AGENT_HISTORY = 500;
/** Output that means a server finished starting (in addition to printing a localhost URL). */
const READY_REGEX =
  /\b(listening|ready|started|serving|running at|compiled successfully|server is up|local:)\b/i;
const READY_FALLBACK_MS = 8000;
const BG_POLL_MS = 2000;
const BG_MISSING_FILE_TIMEOUT_MS = 60_000;
const BG_REMOVED_FILE_TIMEOUT_MS = 10_000;
const BG_READ_CHUNK = 64 * 1024;
/** The CLI appends this line to a background command's output file when it ends. */
const BG_EXIT_REGEX = /\[exited with code (-?\d+)\]\s*$/;
/**
 * Matches the CLI's own short background-task handoff notice at the start of tool output
 * (not arbitrary command stdout like `git show` diffs containing this file's source).
 */
const BG_NOTICE_REGEX =
  /^\s*Command (?:running in (?:the )?background|did not complete within [^\r\n]+? moved to the background)[^\r\n]*?Output is being written to:\s*([^\r\n]+?\.output)(?=[.\s]|$)/i;
const BG_OUTPUT_PATH_REGEX =
  /Output is being written to:\s*([^\r\n]+?\.output)(?=[.\s]|$)/i;
const INVALID_PATH_CHARS = /[*?"<>|\r\n]/;
const URL_REGEX = /https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0):\d{2,5}[^\s"'`)]*/gi;

function isValidOutputFilePath(candidate: string): boolean {
  const trimmed = candidate.trim();
  if (!trimmed || INVALID_PATH_CHARS.test(trimmed)) return false;
  return path.isAbsolute(trimmed) || /^[A-Za-z]:[\\/]/.test(trimmed);
}

/**
 * Extracts the real `.output` path from a CLI background handoff notice.
 * Returns null for normal command output (such as diffs or logs quoting the phrase).
 */
export function extractBackgroundOutputFile(
  output: string,
  explicitlyBackgrounded?: boolean,
): string | null {
  if (!output) return null;
  const anchored = BG_NOTICE_REGEX.exec(output)?.[1]?.trim();
  if (anchored && isValidOutputFilePath(anchored)) {
    return anchored;
  }
  if (explicitlyBackgrounded && output.length < 2048) {
    const loose = BG_OUTPUT_PATH_REGEX.exec(output)?.[1]?.trim();
    if (loose && isValidOutputFilePath(loose)) {
      return loose;
    }
  }
  return null;
}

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
  private bgPollTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly emitUpdated: (proc: ManagedProcess) => void,
    private readonly emitLog: (data: {
      processId: string;
      chunk: string;
      stream: "stdout" | "stderr";
    }) => void,
    private readonly options?: {
      bgPollMs?: number;
      bgMissingFileTimeoutMs?: number;
    },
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

  /** Removes one finished entry (any origin). Running processes are left alone. */
  removeFinished(processId: string): boolean {
    const entry = this.entries.get(processId);
    if (!entry || entry.meta.status === "running") return false;
    this.entries.delete(processId);
    return true;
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
    /** The tool call asked for `run_in_background`. */
    background?: boolean;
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
      ...(input.background ? { background: true } : {}),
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
  }): ManagedProcess | null {
    const procId = this.activeAgentCmdByToolId.get(input.toolId);
    if (!procId) return null;
    this.activeAgentCmdByToolId.delete(input.toolId);

    const entry = this.entries.get(procId);
    if (!entry) return null;

    if (input.output) {
      this.appendLog(entry, input.output + "\n", input.isError ? "stderr" : "stdout");
    }

    // The CLI hands long or `run_in_background` commands to its own background runner and
    // returns immediately; the command keeps going and writes to an output file.
    const outputFile = !input.isError
      ? extractBackgroundOutputFile(input.output, entry.meta.background)
      : null;
    if (outputFile) {
      entry.meta.background = true;
      entry.meta.outputFile = outputFile;
      entry.outputOffset = 0;
      entry.bgFileSeen = false;
      entry.bgMissingSince = undefined;
      const snapshot = { ...entry.meta };
      this.emitUpdated(snapshot);
      this.ensureBgPoll();
      return snapshot;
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
    return null;
  }

  private ensureBgPoll(): void {
    if (this.bgPollTimer) return;
    this.bgPollTimer = setInterval(
      () => this.pollBackground(),
      this.options?.bgPollMs ?? BG_POLL_MS,
    );
    this.bgPollTimer.unref?.();
  }

  /** Streams new output from running background commands and detects when they end. */
  private pollBackground(): void {
    let anyRunning = false;
    const now = Date.now();
    const missingTimeoutMs =
      this.options?.bgMissingFileTimeoutMs ?? BG_MISSING_FILE_TIMEOUT_MS;
    for (const entry of this.entries.values()) {
      const file = entry.meta.outputFile;
      if (!entry.meta.background || !file || entry.meta.status !== "running") continue;
      anyRunning = true;
      try {
        const size = fs.statSync(file).size;
        entry.bgFileSeen = true;
        entry.bgMissingSince = undefined;
        let offset = entry.outputOffset ?? 0;
        if (size < offset) offset = 0;
        let text = "";
        if (size > offset) {
          const len = Math.min(size - offset, BG_READ_CHUNK);
          const buf = Buffer.alloc(len);
          const fd = fs.openSync(file, "r");
          try {
            fs.readSync(fd, buf, 0, len, offset);
          } finally {
            fs.closeSync(fd);
          }
          entry.outputOffset = offset + len;
          text = buf.toString("utf8");
          this.appendLog(entry, text, "stdout");
        }
        if (entry.outputOffset === size) {
          const tail = this.tailOfOutput(entry, file, size);
          const m = BG_EXIT_REGEX.exec(tail);
          if (m) {
            const code = Number(m[1]);
            entry.meta.exitCode = code;
            entry.meta.status = code === 0 ? "exited" : "failed";
            entry.meta.stoppedAt = Date.now();
            entry.meta.notifyPending = true;
            this.emitUpdated({ ...entry.meta });
          }
        }
      } catch {
        // Output file not created yet (or removed): wait briefly, then stop polling so a
        // missing/cleaned-up file can never leave a process stuck as "running" forever.
        if (entry.bgMissingSince === undefined) {
          entry.bgMissingSince = now;
        }
        const limit = entry.bgFileSeen
          ? Math.min(missingTimeoutMs, BG_REMOVED_FILE_TIMEOUT_MS)
          : missingTimeoutMs;
        if (now - entry.bgMissingSince >= limit) {
          entry.meta.status = "exited";
          entry.meta.stoppedAt = now;
          this.emitUpdated({ ...entry.meta });
        }
      }
    }
    if (!anyRunning && this.bgPollTimer) {
      clearInterval(this.bgPollTimer);
      this.bgPollTimer = null;
    }
  }

  private tailOfOutput(entry: InternalProcessEntry, file: string, size: number): string {
    const len = Math.min(size, 256);
    if (len === 0) return "";
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(file, "r");
    try {
      fs.readSync(fd, buf, 0, len, size - len);
    } finally {
      fs.closeSync(fd);
    }
    return buf.toString("utf8");
  }

  /** The user reviewed (or dismissed) a finished background command's notification. */
  dismissNotice(processId: string): ManagedProcess | null {
    const entry = this.entries.get(processId);
    if (!entry) return null;
    if (entry.meta.notifyPending) {
      entry.meta.notifyPending = false;
      this.emitUpdated({ ...entry.meta });
    }
    return { ...entry.meta };
  }

  /** Records the side chat created to continue a background command's result. */
  setContinuedSession(
    processId: string,
    sessionId: string,
    sessionTitle?: string | null,
  ): ManagedProcess | null {
    const entry = this.entries.get(processId);
    if (!entry) return null;
    entry.meta.continuedSessionId = sessionId;
    entry.meta.continuedSessionTitle = sessionTitle ?? null;
    this.emitUpdated({ ...entry.meta });
    return { ...entry.meta };
  }

  /** Shows a finished background command's notification again. */
  restoreNotice(processId: string): void {
    const entry = this.entries.get(processId);
    if (!entry || entry.meta.status === "running" || entry.meta.notifyPending) return;
    entry.meta.notifyPending = true;
    this.emitUpdated({ ...entry.meta });
  }

  finishAllForSession(sessionId: string): void {
    for (const entry of this.entries.values()) {
      if (
        entry.meta.origin === "chat_agent" &&
        !entry.meta.background &&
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
    if (this.bgPollTimer) {
      clearInterval(this.bgPollTimer);
      this.bgPollTimer = null;
    }
    const running = Array.from(this.entries.values()).filter(
      (e) => e.meta.origin === "shortcut" && e.meta.status === "running",
    );
    await Promise.all(running.map((e) => this.stop(e.meta.id)));
  }
}
