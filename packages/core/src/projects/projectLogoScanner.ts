import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { Project } from "@pump/shared";
import type { PumpPaths } from "../db/paths.js";

const execFileAsync = promisify(execFile);

const IMAGE_EXTS = new Set([".png", ".svg", ".ico", ".webp", ".jpg", ".jpeg"]);
const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".turbo",
  ".cache",
  ".smp-attachments",
  "coverage",
  "out",
  "target",
  "bin",
  "obj",
  "__pycache__",
  ".venv",
  "venv",
  "vendor",
]);

export interface SavedLogoCandidate {
  id: string;
  label: string;
  sourcePath: string;
  storedFile: string;
  mimeType: string;
  score: number;
}

interface ProjectLogoManifest {
  projectId: string;
  selectedLogoId: string | null;
  /** User explicitly chose the default icon; rescans must not auto-pick a logo. */
  useDefault?: boolean;
  candidates: SavedLogoCandidate[];
  updatedAt: number;
}

export interface ProjectLogoView {
  selectedLogoDataUrl: string | null;
  selectedLogoId: string | null;
  candidates: Array<{
    id: string;
    label: string;
    sourcePath: string;
    dataUrl: string;
  }>;
}

function mimeForExt(ext: string): string {
  switch (ext.toLowerCase()) {
    case ".svg":
      return "image/svg+xml";
    case ".ico":
      return "image/x-icon";
    case ".webp":
      return "image/webp";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    default:
      return "image/png";
  }
}

function fileToDataUrl(filePath: string, mimeType: string): string | null {
  try {
    const stat = fs.statSync(filePath);
    if (stat.size <= 0 || stat.size > 1.5 * 1024 * 1024) return null;
    const buf = fs.readFileSync(filePath);
    return `data:${mimeType};base64,${buf.toString("base64")}`;
  } catch {
    return null;
  }
}

function logoDirForProject(paths: PumpPaths, projectId: string): string {
  return path.join(paths.homeDir, "project-logos", projectId);
}

function manifestPathForProject(paths: PumpPaths, projectId: string): string {
  return path.join(logoDirForProject(paths, projectId), "manifest.json");
}

function readManifest(
  paths: PumpPaths,
  projectId: string,
): ProjectLogoManifest | null {
  try {
    const raw = fs.readFileSync(manifestPathForProject(paths, projectId), "utf8");
    return JSON.parse(raw) as ProjectLogoManifest;
  } catch {
    return null;
  }
}

function writeManifest(paths: PumpPaths, manifest: ProjectLogoManifest): void {
  const dir = logoDirForProject(paths, manifest.projectId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    manifestPathForProject(paths, manifest.projectId),
    JSON.stringify(manifest, null, 2),
    "utf8",
  );
}

export function getProjectLogoView(
  paths: PumpPaths,
  projectId: string,
): ProjectLogoView {
  const manifest = readManifest(paths, projectId);
  if (!manifest) {
    return { selectedLogoDataUrl: null, selectedLogoId: null, candidates: [] };
  }
  const dir = logoDirForProject(paths, projectId);
  const candidates = manifest.candidates
    .map((c) => {
      const fullPath = path.join(dir, c.storedFile);
      const dataUrl = fileToDataUrl(fullPath, c.mimeType);
      if (!dataUrl) return null;
      return {
        id: c.id,
        label: c.label,
        sourcePath: c.sourcePath,
        dataUrl,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  // `useDefault` = the user explicitly chose the default icon: never fall back
  // to the first detected candidate in that case.
  const selected = manifest.useDefault
    ? null
    : (candidates.find((c) => c.id === manifest.selectedLogoId) ??
      (manifest.selectedLogoId ? null : candidates[0] ?? null));

  return {
    selectedLogoDataUrl: selected?.dataUrl ?? null,
    selectedLogoId: selected?.id ?? null,
    candidates,
  };
}

export function listAllProjectLogos(
  paths: PumpPaths,
  projects: Project[],
): Record<string, ProjectLogoView> {
  const out: Record<string, ProjectLogoView> = {};
  for (const p of projects) {
    out[p.id] = getProjectLogoView(paths, p.id);
  }
  return out;
}

interface DiscoveredImage {
  relativePath: string;
  absolutePath: string;
  name: string;
  ext: string;
  size: number;
  score: number;
}

function scoreLogoCandidate(
  relativePath: string,
  projectName: string,
  size: number,
): number {
  const lower = relativePath.toLowerCase().replaceAll("\\", "/");
  const base = path.basename(lower, path.extname(lower));
  const ext = path.extname(lower);
  const projTokens = projectName
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3);

  let score = 0;

  // Strong logo keywords in filename
  if (/(^|[-_./])(logo|brand|app[-_]?icon|icon|favicon|apple-touch-icon|mark|emblem|monogram|badge)($|[-_./])/.test(lower)) {
    score += 45;
  }
  if (/logo/.test(base)) score += 35;
  if (/icon|favicon/.test(base)) score += 25;
  if (/^logo$|^icon$|^favicon$|^app-icon$/.test(base)) score += 20;

  // Project name match
  for (const tok of projTokens) {
    if (base.includes(tok)) score += 25;
  }

  // Preferred locations
  if (/(^|\/)(assets|public|static|icons|branding|images|img|resources|build)\//.test(lower)) {
    score += 12;
  }

  // Preferred formats for crisp icons
  if (ext === ".svg") score += 18;
  else if (ext === ".png") score += 14;
  else if (ext === ".webp") score += 10;
  else if (ext === ".ico") score += 8;

  // Penalize screenshots, banners, textures, sprites, thumbnails, test fixtures
  if (/(screenshot|capture|banner|hero|background|bg[-_]|wallpaper|texture|sprite|tile|avatar|photo|mock|preview|demo|fixture|test)/.test(lower)) {
    score -= 40;
  }
  if (size > 900 * 1024) score -= 20;
  if (size < 120) score -= 30;

  // Prefer shallower paths
  const depth = lower.split("/").length - 1;
  score -= Math.min(depth * 3, 18);

  return score;
}

function collectProjectImages(
  rootPath: string,
  projectName: string,
  maxFiles = 400,
): DiscoveredImage[] {
  const results: DiscoveredImage[] = [];
  if (!fs.existsSync(rootPath)) return results;

  const queue: Array<{ dir: string; depth: number }> = [{ dir: rootPath, depth: 0 }];
  while (queue.length > 0 && results.length < maxFiles) {
    const current = queue.shift()!;
    if (current.depth > 5) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (results.length >= maxFiles) break;
      const full = path.join(current.dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
        queue.push({ dir: full, depth: current.depth + 1 });
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (!IMAGE_EXTS.has(ext)) continue;
        let size = 0;
        try {
          size = fs.statSync(full).size;
        } catch {
          continue;
        }
        if (size <= 0 || size > 2 * 1024 * 1024) continue;
        const relativePath = path.relative(rootPath, full).replaceAll("\\", "/");
        results.push({
          relativePath,
          absolutePath: full,
          name: entry.name,
          ext,
          size,
          score: scoreLogoCandidate(relativePath, projectName, size),
        });
      }
    }
  }
  return results;
}

async function pickBestLogoWithAi(
  projectName: string,
  candidates: DiscoveredImage[],
): Promise<string | null> {
  if (candidates.length <= 1) return candidates[0]?.relativePath ?? null;
  const listText = candidates
    .map((c, idx) => `${idx + 1}. ${c.relativePath} (${Math.round(c.size / 1024)}KB)`)
    .join("\n");
  const prompt = [
    `Pick the single best app/project logo icon for project "${projectName}" from this list.`,
    "Prefer clean square app icons, brand marks, or favicons over wide banners or screenshots.",
    "Reply with ONLY the exact file path from the list, nothing else.",
    listText,
  ].join("\n");

  try {
    const { stdout } = await execFileAsync(
      "claude",
      ["--print", "--output-format", "text", "--model", "haiku", "--no-session-persistence", prompt],
      { timeout: 10_000, windowsHide: true, maxBuffer: 64 * 1024 },
    );
    const answer = (stdout ?? "").trim().replace(/^["'`]+|["'`]+$/g, "");
    const match = candidates.find(
      (c) =>
        c.relativePath.toLowerCase() === answer.toLowerCase() ||
        answer.toLowerCase().includes(c.relativePath.toLowerCase()),
    );
    return match?.relativePath ?? null;
  } catch {
    return null;
  }
}

export async function scanProjectLogos(
  paths: PumpPaths,
  project: Project,
  useAiRanking = true,
): Promise<ProjectLogoView> {
  const allImages = collectProjectImages(project.rootPath, project.name);
  const strongCandidates = allImages
    .filter((img) => img.score >= 25)
    .sort((a, b) => b.score - a.score)
    .slice(0, 8);

  const existingManifest = readManifest(paths, project.id);
  const dir = logoDirForProject(paths, project.id);
  fs.mkdirSync(dir, { recursive: true });

  // Preserve any custom-uploaded logo candidates
  const preservedCustom = (existingManifest?.candidates ?? []).filter((c) =>
    c.id.startsWith("custom-") || c.id.startsWith("picked-"),
  );

  const savedCandidates: SavedLogoCandidate[] = [...preservedCustom];
  const seenHashes = new Set<string>();

  for (const img of strongCandidates) {
    try {
      const buf = fs.readFileSync(img.absolutePath);
      const hash = crypto.createHash("sha1").update(buf).digest("hex").slice(0, 12);
      if (seenHashes.has(hash)) continue;
      seenHashes.add(hash);

      const storedFile = `cand-${hash}${img.ext}`;
      fs.writeFileSync(path.join(dir, storedFile), buf);
      savedCandidates.push({
        id: `cand-${hash}`,
        label: img.name,
        sourcePath: img.relativePath,
        storedFile,
        mimeType: mimeForExt(img.ext),
        score: img.score,
      });
    } catch {
      // skip unreadable image
    }
  }

  let selectedLogoId = existingManifest?.selectedLogoId ?? null;
  const stillValid =
    selectedLogoId && savedCandidates.some((c) => c.id === selectedLogoId);

  const useDefault = existingManifest?.useDefault === true;
  if (useDefault) selectedLogoId = null;

  if (!useDefault && !stillValid && savedCandidates.length > 0) {
    let bestPath: string | null = null;
    if (useAiRanking && strongCandidates.length > 1) {
      bestPath = await pickBestLogoWithAi(project.name, strongCandidates);
    }
    const aiPicked = bestPath
      ? savedCandidates.find((c) => c.sourcePath === bestPath)
      : null;
    selectedLogoId = (aiPicked ?? savedCandidates[0]!).id;
  }

  writeManifest(paths, {
    projectId: project.id,
    selectedLogoId,
    ...(useDefault ? { useDefault: true } : {}),
    candidates: savedCandidates,
    updatedAt: Date.now(),
  });

  return getProjectLogoView(paths, project.id);
}

export function listProjectImagesForPicker(
  project: Project,
  query?: string,
): Array<{ relativePath: string; name: string; size: number; dataUrl: string }> {
  const all = collectProjectImages(project.rootPath, project.name, 500);
  const q = (query ?? "").trim().toLowerCase();
  const filtered = q
    ? all.filter(
        (img) =>
          img.relativePath.toLowerCase().includes(q) ||
          img.name.toLowerCase().includes(q),
      )
    : all;

  filtered.sort((a, b) => b.score - a.score);

  const out: Array<{
    relativePath: string;
    name: string;
    size: number;
    dataUrl: string;
  }> = [];
  for (const img of filtered.slice(0, 80)) {
    const dataUrl = fileToDataUrl(img.absolutePath, mimeForExt(img.ext));
    if (!dataUrl) continue;
    out.push({
      relativePath: img.relativePath,
      name: img.name,
      size: img.size,
      dataUrl,
    });
  }
  return out;
}

export function selectProjectLogo(
  paths: PumpPaths,
  project: Project,
  params: {
    candidateId?: string;
    projectRelativePath?: string;
    customImage?: { name: string; mimeType: string; base64: string };
    clear?: boolean;
  },
): ProjectLogoView {
  const dir = logoDirForProject(paths, project.id);
  fs.mkdirSync(dir, { recursive: true });
  const manifest: ProjectLogoManifest = readManifest(paths, project.id) ?? {
    projectId: project.id,
    selectedLogoId: null,
    candidates: [],
    updatedAt: Date.now(),
  };

  if (params.clear) {
    manifest.selectedLogoId = null;
    manifest.useDefault = true;
    manifest.updatedAt = Date.now();
    writeManifest(paths, manifest);
    return getProjectLogoView(paths, project.id);
  }
  manifest.useDefault = false;

  if (params.candidateId) {
    if (manifest.candidates.some((c) => c.id === params.candidateId)) {
      manifest.selectedLogoId = params.candidateId;
      manifest.updatedAt = Date.now();
      writeManifest(paths, manifest);
    }
    return getProjectLogoView(paths, project.id);
  }

  if (params.projectRelativePath) {
    const abs = path.resolve(project.rootPath, params.projectRelativePath);
    const rootLower = path.resolve(project.rootPath).toLowerCase();
    if (!abs.toLowerCase().startsWith(rootLower) || !fs.existsSync(abs)) {
      throw new Error("Selected image file was not found in project");
    }
    const ext = path.extname(abs).toLowerCase() || ".png";
    const buf = fs.readFileSync(abs);
    const hash = crypto.createHash("sha1").update(buf).digest("hex").slice(0, 12);
    const id = `picked-${hash}`;
    const storedFile = `${id}${ext}`;
    fs.writeFileSync(path.join(dir, storedFile), buf);
    const nextCand: SavedLogoCandidate = {
      id,
      label: path.basename(abs),
      sourcePath: params.projectRelativePath,
      storedFile,
      mimeType: mimeForExt(ext),
      score: 100,
    };
    manifest.candidates = [
      nextCand,
      ...manifest.candidates.filter((c) => c.id !== id),
    ];
    manifest.selectedLogoId = id;
    manifest.updatedAt = Date.now();
    writeManifest(paths, manifest);
    return getProjectLogoView(paths, project.id);
  }

  if (params.customImage) {
    const extMap: Record<string, string> = {
      "image/svg+xml": ".svg",
      "image/webp": ".webp",
      "image/jpeg": ".jpg",
      "image/x-icon": ".ico",
    };
    const ext = extMap[params.customImage.mimeType] ?? ".png";
    const buf = Buffer.from(params.customImage.base64, "base64");
    const hash = crypto.createHash("sha1").update(buf).digest("hex").slice(0, 12);
    const id = `custom-${hash}`;
    const storedFile = `${id}${ext}`;
    fs.writeFileSync(path.join(dir, storedFile), buf);
    const nextCand: SavedLogoCandidate = {
      id,
      label: params.customImage.name || "Custom Logo",
      sourcePath: "Custom upload",
      storedFile,
      mimeType: params.customImage.mimeType || "image/png",
      score: 100,
    };
    manifest.candidates = [
      nextCand,
      ...manifest.candidates.filter((c) => c.id !== id),
    ];
    manifest.selectedLogoId = id;
    manifest.updatedAt = Date.now();
    writeManifest(paths, manifest);
    return getProjectLogoView(paths, project.id);
  }

  return getProjectLogoView(paths, project.id);
}
