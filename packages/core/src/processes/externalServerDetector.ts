// Finds web servers for a project that SMP did not start itself (a terminal,
// an earlier session, a launcher script...). It works from what the OS can
// tell us, not from SMP's own bookkeeping:
//
//   1. every listening TCP port and the pid that owns it,
//   2. the process tree, so each listener can be walked up to whatever launched
//      it ("npm run gamelab" -> cmd -> node gamelab.mjs -> node server.mjs),
//   3. a listener belongs to the project when a command line in that chain
//      names a file inside the project root, and belongs to a run shortcut when
//      the chain contains the shortcut's command ("run gamelab") or its script body,
//   4. the expected port and hostname are read from the script and the files
//      the chain runs (e.g. `const UI_HOST_NAME = 'gamelab.localhost'`),
//   5. finally the URL is requested over HTTP; only ports that answer are reported.

import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { CommandShortcut, ExternalServer } from "@pump/shared";

interface SysProcess {
  pid: number;
  ppid: number;
  commandLine: string;
}

interface Listener {
  pid: number;
  port: number;
  address: string;
}

const EXEC_TIMEOUT_MS = 8000;
const PROBE_TIMEOUT_MS = 1500;
const MAX_CHAIN = 16;
const MAX_SCAN_BYTES = 512 * 1024;
const SNAPSHOT_TTL_MS = 3000;

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      { windowsHide: true, timeout: EXEC_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 },
      (err, stdout) => resolve(err && !stdout ? "" : String(stdout ?? "")),
    );
  });
}

async function listProcesses(): Promise<SysProcess[]> {
  if (process.platform === "win32") {
    const out = await run("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress",
    ]);
    try {
      // some command lines hold raw control characters that ConvertTo-Json (5.1) leaves unescaped
      const parsed = JSON.parse(out.replace(/[\u0000-\u001f]/g, " ")) as
        | { ProcessId: number; ParentProcessId: number; CommandLine: string | null }[]
        | { ProcessId: number; ParentProcessId: number; CommandLine: string | null };
      const list = Array.isArray(parsed) ? parsed : [parsed];
      return list.map((p) => ({
        pid: p.ProcessId,
        ppid: p.ParentProcessId,
        commandLine: p.CommandLine ?? "",
      }));
    } catch {
      return [];
    }
  }
  const out = await run("ps", ["-axww", "-o", "pid=,ppid=,command="]);
  const procs: SysProcess[] = [];
  for (const line of out.split("\n")) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
    if (m) procs.push({ pid: Number(m[1]), ppid: Number(m[2]), commandLine: m[3] ?? "" });
  }
  return procs;
}

function splitHostPort(s: string): { address: string; port: number } | null {
  const i = s.lastIndexOf(":");
  if (i < 0) return null;
  const port = Number(s.slice(i + 1));
  if (!Number.isInteger(port) || port <= 0) return null;
  return { address: s.slice(0, i).replace(/^\[|\]$/g, ""), port };
}

async function listListeners(): Promise<Listener[]> {
  const listeners: Listener[] = [];
  if (process.platform === "win32") {
    const out = await run("netstat", ["-ano", "-p", "TCP"]);
    const out6 = await run("netstat", ["-ano", "-p", "TCPv6"]);
    for (const line of `${out}\n${out6}`.split(/\r?\n/)) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 5 || !/^TCP/i.test(parts[0] ?? "") || parts[3] !== "LISTENING") continue;
      const hp = splitHostPort(parts[1] ?? "");
      const pid = Number(parts[4]);
      if (hp && pid > 0) listeners.push({ pid, ...hp });
    }
    return listeners;
  }
  const lsof = await run("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pn"]);
  if (lsof) {
    let pid = 0;
    for (const line of lsof.split("\n")) {
      if (line.startsWith("p")) pid = Number(line.slice(1));
      else if (line.startsWith("n") && pid) {
        const hp = splitHostPort(line.slice(1));
        if (hp) listeners.push({ pid, ...hp });
      }
    }
    return listeners;
  }
  // Linux without lsof
  const ss = await run("ss", ["-ltnpH"]);
  for (const line of ss.split("\n")) {
    const parts = line.trim().split(/\s+/);
    const hp = parts[3] ? splitHostPort(parts[3]) : null;
    const pidMatch = line.match(/pid=(\d+)/);
    if (hp && pidMatch) listeners.push({ pid: Number(pidMatch[1]), ...hp });
  }
  return listeners;
}

let snapshotCache: { at: number; value: Promise<{ procs: SysProcess[]; listeners: Listener[] }> } | null =
  null;

function systemSnapshot(): Promise<{ procs: SysProcess[]; listeners: Listener[] }> {
  if (snapshotCache && Date.now() - snapshotCache.at < SNAPSHOT_TTL_MS) return snapshotCache.value;
  const value = Promise.all([listProcesses(), listListeners()]).then(([procs, listeners]) => ({
    procs,
    listeners,
  }));
  snapshotCache = { at: Date.now(), value };
  return value;
}

/** Lowercase, forward slashes, collapsed whitespace: makes command lines comparable. */
function norm(s: string): string {
  return s.replace(/\\/g, "/").replace(/\s+/g, " ").trim().toLowerCase();
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** True when the command line names the project root or a path inside it. */
function mentionsRoot(cmdNorm: string, rootNorm: string): boolean {
  let from = 0;
  for (;;) {
    const i = cmdNorm.indexOf(rootNorm, from);
    if (i < 0) return false;
    const next = cmdNorm[i + rootNorm.length];
    // "C:\proj\x" or "C:\proj" but not "C:\proj - Copy" / "C:\project2"
    if (next === undefined || next === "/" || next === '"' || next === "'" || next === " " && !/^ -/.test(cmdNorm.slice(i + rootNorm.length))) {
      return true;
    }
    from = i + 1;
  }
}

function readScripts(rootPath: string): Record<string, string> {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(rootPath, "package.json"), "utf8")) as {
      scripts?: Record<string, string>;
    };
    return pkg.scripts ?? {};
  } catch {
    return {};
  }
}

/** Patterns that mean "this command line is running this shortcut". */
function shortcutMatchers(sc: CommandShortcut, scripts: Record<string, string>): ((c: string) => boolean)[] {
  const matchers: ((c: string) => boolean)[] = [];
  const scriptName = sc.id.startsWith("pkg:") ? sc.id.split(":").slice(2).join(":") : null;
  if (scriptName) {
    const name = escapeRe(scriptName.toLowerCase());
    const runRe = new RegExp(`(?:^|[\\s/"])(?:npm|npm-cli\\.js|pnpm|pnpm\\.c?js|yarn|yarn\\.c?js|bun)(?:\\.cmd)?"?\\s+(?:run(?:-script)?\\s+)?${name}(?:\\s|"|$)`);
    matchers.push((c) => runRe.test(c));
    const body = scripts[scriptName];
    if (body && body.trim().length >= 6) {
      const bodyNorm = norm(body);
      matchers.push((c) => c.includes(bodyNorm));
    }
  } else {
    const line = norm(sc.commandLine);
    if (line.length >= 6) matchers.push((c) => c.includes(line));
  }
  return matchers;
}

/** Files inside the project that a chain runs, plus the script's entry file. */
function filesToScan(chain: SysProcess[], rootPath: string, scriptBody: string | undefined): string[] {
  const files = new Set<string>();
  const consider = (token: string) => {
    const t = token.replace(/^["']|["']$/g, "");
    if (!/\.(m?[jt]s|cjs|py|rb|php|go)$/i.test(t)) return;
    const abs = path.isAbsolute(t) ? t : path.join(rootPath, t);
    const rel = path.relative(rootPath, abs);
    if (rel.startsWith("..") || path.isAbsolute(rel)) return;
    if (/node_modules/.test(rel)) return;
    files.add(abs);
  };
  for (const p of chain) p.commandLine.split(/\s+/).forEach(consider);
  scriptBody?.split(/\s+/).forEach(consider);
  return [...files];
}

interface Hints {
  host: string | null;
  ports: Set<number>;
}

function readHints(files: string[], scriptBody: string | undefined): Hints {
  const hints: Hints = { host: null, ports: new Set() };
  const texts: string[] = scriptBody ? [scriptBody] : [];
  for (const f of files) {
    try {
      const stat = fs.statSync(f);
      if (!stat.isFile()) continue;
      const fd = fs.openSync(f, "r");
      const buf = Buffer.alloc(Math.min(stat.size, MAX_SCAN_BYTES));
      fs.readSync(fd, buf, 0, buf.length, 0);
      fs.closeSync(fd);
      texts.push(buf.toString("utf8"));
    } catch {
      // unreadable: skip
    }
  }
  const portRe = /(?:--port[=\s]+|-p\s+|\bport\b[^\n]{0,40}?['"(=:\s])(\d{2,5})\b/gi;
  const hostRe = /\b([a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.localhost)\b/i;
  for (const text of texts) {
    for (const m of text.matchAll(portRe)) {
      const n = Number(m[1]);
      if (n >= 80 && n <= 65535) hints.ports.add(n);
    }
    if (!hints.host) {
      const h = text.match(hostRe);
      if (h?.[1]) hints.host = h[1].toLowerCase();
    }
  }
  return hints;
}

interface ProbeResult {
  ok: boolean;
  status: number;
  html: boolean;
}

function probe(address: string, port: number, hostHeader: string): Promise<ProbeResult> {
  const target =
    address === "0.0.0.0" || address === "*" || address === ""
      ? "127.0.0.1"
      : address === "::" || address === "[::]"
        ? "::1"
        : address;
  return new Promise((resolve) => {
    const req = http.request(
      {
        host: target,
        port,
        path: "/",
        method: "GET",
        timeout: PROBE_TIMEOUT_MS,
        headers: { Host: `${hostHeader}:${port}`, Accept: "text/html,*/*" },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const html = /text\/html/i.test(String(res.headers["content-type"] ?? ""));
        res.resume();
        resolve({ ok: status > 0 && status < 500 && status !== 421, status, html });
      },
    );
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve({ ok: false, status: 0, html: false }));
    req.end();
  });
}

function hostFor(address: string): string {
  if (address === "::1" || address === "127.0.0.1" || address === "0.0.0.0" || address === "::" || address === "*") {
    return "localhost";
  }
  return address.includes(":") ? `[${address}]` : address;
}

export interface DetectExternalOptions {
  rootPath: string;
  shortcuts: CommandShortcut[];
  /** Pids of processes SMP already tracks; their servers are not "external". */
  managedPids: number[];
}

/** Root pids that may be stopped through stopExternalServer, from the last detection. */
const stoppable = new Map<number, string>();

export async function detectExternalServers(opts: DetectExternalOptions): Promise<ExternalServer[]> {
  const { procs, listeners } = await systemSnapshot();
  if (procs.length === 0 || listeners.length === 0) return [];

  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const rootNorm = norm(path.resolve(opts.rootPath)).replace(/\/+$/, "");
  const managed = new Set(opts.managedPids);
  const scripts = readScripts(opts.rootPath);
  const matchers = opts.shortcuts.map((sc) => ({ sc, match: shortcutMatchers(sc, scripts) }));

  // group listeners by pid: one process often listens on several ports / families
  const portsByPid = new Map<number, Listener[]>();
  for (const l of listeners) {
    const list = portsByPid.get(l.pid) ?? [];
    if (!list.some((x) => x.port === l.port)) list.push(l);
    portsByPid.set(l.pid, list);
  }

  interface Candidate {
    listener: Listener;
    chain: SysProcess[];
    shortcut: CommandShortcut | null;
    stopPid: number;
  }
  const candidates: Candidate[] = [];

  for (const [pid, pidListeners] of portsByPid) {
    const chain: SysProcess[] = [];
    let cur = byPid.get(pid);
    let isManaged = false;
    while (cur && chain.length < MAX_CHAIN) {
      if (cur.pid === process.pid || cur.pid <= 4) break; // don't walk into SMP itself / the OS
      if (managed.has(cur.pid)) {
        isManaged = true;
        break;
      }
      chain.push(cur);
      if (cur.ppid === cur.pid) break;
      cur = byPid.get(cur.ppid);
    }
    if (isManaged || chain.length === 0) continue;

    const normChain = chain.map((p) => norm(p.commandLine));
    if (!normChain.some((c) => mentionsRoot(c, rootNorm))) continue;

    let shortcut: CommandShortcut | null = null;
    let stopIdx = -1;
    for (let i = normChain.length - 1; i >= 0 && !shortcut; i--) {
      for (const { sc, match } of matchers) {
        if (match.some((m) => m(normChain[i]!))) {
          shortcut = sc;
          stopIdx = i;
          break;
        }
      }
    }
    if (stopIdx < 0) {
      // Not a known shortcut: only count it when the listener itself runs from the
      // project (an editor opened on the folder also names it, but is not a server of it).
      if (!mentionsRoot(normChain[0]!, rootNorm)) continue;
      // highest ancestor that still points into the project
      for (let i = normChain.length - 1; i >= 0; i--) {
        if (mentionsRoot(normChain[i]!, rootNorm)) {
          stopIdx = i;
          break;
        }
      }
    }
    for (const listener of pidListeners) {
      candidates.push({ listener, chain, shortcut, stopPid: chain[Math.max(stopIdx, 0)]!.pid });
    }
  }

  const results = await Promise.all(
    candidates.map(async (c) => {
      const scriptName = c.shortcut?.id.startsWith("pkg:") ? c.shortcut.id.split(":").slice(2).join(":") : null;
      const body = scriptName ? scripts[scriptName] : undefined;
      const hints = readHints(filesToScan(c.chain, opts.rootPath, body), body);
      const loopback = /^(127\.|::1$|0\.0\.0\.0$|::$|\*$|$)/.test(c.listener.address);
      const host = hints.host && loopback ? hints.host : hostFor(c.listener.address);
      // *.localhost names resolve to loopback in browsers; servers that check the
      // Host header get the name they expect, others are tried without it
      let result = await probe(c.listener.address, c.listener.port, host);
      let usedHost = host;
      if (!result.ok && host !== "localhost" && loopback) {
        result = await probe(c.listener.address, c.listener.port, "localhost");
        usedHost = "localhost";
      }
      if (!result.ok) return null;
      const server: ExternalServer = {
        pid: c.listener.pid,
        stopPid: c.stopPid,
        port: c.listener.port,
        url: `http://${usedHost}:${c.listener.port}`,
        commandLine: c.chain[0]!.commandLine,
        rootCommandLine: c.chain[c.chain.length - 1]!.commandLine,
        shortcutId: c.shortcut?.id ?? null,
        expectedPort: hints.ports.has(c.listener.port),
        html: result.html,
      };
      return server;
    }),
  );

  const found = results.filter((r): r is ExternalServer => r !== null);
  // best first: the port the script asks for, then pages, then the lowest port
  found.sort(
    (a, b) =>
      Number(b.expectedPort) - Number(a.expectedPort) ||
      Number(b.html) - Number(a.html) ||
      a.port - b.port,
  );
  for (const s of found) stoppable.set(s.stopPid, s.rootCommandLine);
  return found;
}

/** Stops a server found by detectExternalServers (only pids it reported). */
export async function stopExternalServer(stopPid: number): Promise<boolean> {
  if (!stoppable.has(stopPid)) return false;
  stoppable.delete(stopPid);
  snapshotCache = null;
  await new Promise<void>((resolve) => {
    if (process.platform === "win32") {
      execFile("taskkill", ["/PID", String(stopPid), "/T", "/F"], { windowsHide: true }, () => resolve());
      return;
    }
    void systemSnapshot().then(({ procs }) => {
      // children first, then the root
      const kids = (pid: number): number[] =>
        procs.filter((p) => p.ppid === pid).flatMap((p) => [...kids(p.pid), p.pid]);
      for (const pid of [...kids(stopPid), stopPid]) {
        try {
          process.kill(pid, "SIGTERM");
        } catch {
          // already gone
        }
      }
      resolve();
    });
  });
  snapshotCache = null;
  return true;
}
