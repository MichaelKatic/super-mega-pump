import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ImportPrefs, ImportToolId, ImportToolStatus } from "@pump/shared";
import { getPumpPaths } from "../db/paths.js";
import type { ScraperRoots } from "./multiToolCollector.js";

export const IMPORT_TOOLS: Array<{
  id: ImportToolId;
  label: string;
  cli: string[];
  dataDirs: (r: ScraperRoots) => Array<string | undefined>;
}> = [
  { id: "claude", label: "Claude Code", cli: ["claude"], dataDirs: (r) => [r.claudeProjectsDir] },
  { id: "codex", label: "OpenAI Codex", cli: ["codex"], dataDirs: (r) => [r.codexSessionsDir] },
  {
    id: "antigravity",
    label: "Google Antigravity",
    cli: ["antigravity", "agy"],
    dataDirs: (r) => [r.antigravityBrainDir, r.antigravityCliBrainDir],
  },
];

const DEFAULT_PREFS: ImportPrefs = { version: 1, tools: {}, autoImportNew: true, configured: false };

export function importPrefsPath(homeDir?: string): string {
  return path.join(homeDir ?? getPumpPaths().homeDir, "import-prefs.json");
}

/** No file = never configured = import everything (the behaviour before this setting existed). */
export function readImportPrefs(homeDir?: string): ImportPrefs {
  try {
    const raw = JSON.parse(
      fs.readFileSync(importPrefsPath(homeDir), "utf8").replace(/^﻿/, ""),
    ) as Partial<ImportPrefs>;
    const tools: Partial<Record<ImportToolId, boolean>> = {};
    for (const t of IMPORT_TOOLS) {
      const v = raw.tools?.[t.id];
      if (typeof v === "boolean") tools[t.id] = v;
    }
    return {
      version: 1,
      tools,
      autoImportNew: raw.autoImportNew !== false,
      configured: true,
    };
  } catch {
    return { ...DEFAULT_PREFS, tools: {} };
  }
}

export function writeImportPrefs(prefs: ImportPrefs, homeDir?: string): void {
  const file = importPrefsPath(homeDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    JSON.stringify({ version: 1, tools: prefs.tools, autoImportNew: prefs.autoImportNew }, null, 2),
    "utf8",
  );
}

/** A tool never explicitly decided on follows `autoImportNew` ("future tools get imported"). */
export function isImportEnabled(prefs: ImportPrefs, id: ImportToolId): boolean {
  return prefs.tools[id] ?? prefs.autoImportNew;
}

function onPath(names: string[]): boolean {
  const exts = process.platform === "win32" ? ["", ".exe", ".cmd", ".bat", ".ps1"] : [""];
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    for (const n of names) for (const e of exts) if (fs.existsSync(path.join(dir, n + e))) return true;
  }
  return false;
}

export function detectImportTools(roots: ScraperRoots, prefs: ImportPrefs): ImportToolStatus[] {
  return IMPORT_TOOLS.map((t) => {
    const hasData = t.dataDirs(roots).some((d) => typeof d === "string" && d.length > 0 && fs.existsSync(d));
    return {
      id: t.id,
      label: t.label,
      detected: hasData || onPath(t.cli),
      hasChats: hasData,
      enabled: isImportEnabled(prefs, t.id),
      explicit: prefs.tools[t.id] !== undefined,
    };
  });
}

/** Roots with every disabled tool pointed at a folder that never exists, so scans skip it. */
export function applyPrefsToRoots(base: ScraperRoots, prefs: ImportPrefs): ScraperRoots {
  const none = path.join(os.tmpdir(), "smp-import-disabled");
  const out = { ...base };
  if (!isImportEnabled(prefs, "claude")) out.claudeProjectsDir = none;
  if (!isImportEnabled(prefs, "codex")) out.codexSessionsDir = none;
  if (!isImportEnabled(prefs, "antigravity")) {
    out.antigravityBrainDir = none;
    out.antigravityCliBrainDir = none;
  }
  return out;
}
