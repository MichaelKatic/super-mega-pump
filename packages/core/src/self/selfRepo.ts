import fs from "node:fs";
import path from "node:path";
import type { Project } from "@pump/shared";
import type { PumpStore } from "../db/repositories.js";
import { inspectGitRepo } from "../git/gitService.js";

export function detectSelfRepoPath(startDir?: string): string | null {
  if (
    process.env.PUMP_SELF_REPO_PATH &&
    fs.existsSync(process.env.PUMP_SELF_REPO_PATH)
  ) {
    return path.resolve(process.env.PUMP_SELF_REPO_PATH);
  }

  const seeds = [startDir, process.cwd(), import.meta.dirname].filter(
    (x): x is string => Boolean(x),
  );

  for (const seed of seeds) {
    let cur = path.resolve(seed);
    for (let i = 0; i < 8; i++) {
      const pkgPath = path.join(cur, "package.json");
      if (fs.existsSync(pkgPath)) {
        try {
          const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
            name?: string;
          };
          if (pkg.name === "super-mega-pump") {
            return cur;
          }
        } catch {
          // Ignore malformed package.json
        }
      }
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  return null;
}

export async function ensureSelfProject(
  store: PumpStore,
  customPath?: string,
): Promise<Project> {
  store.deduplicateProjectsByRootPath();
  const existing = store.getSelfProject();
  if (!customPath && existing && fs.existsSync(existing.rootPath)) {
    if (existing.name !== "Super Mega Pump") {
      return store.upsertProject({
        name: "Super Mega Pump",
        rootPath: existing.rootPath,
        gitRemote: existing.gitRemote,
        defaultBranch: existing.defaultBranch,
        isSelfRepo: true,
      });
    }
    return existing;
  }

  const targetPath = customPath
    ? path.resolve(customPath)
    : detectSelfRepoPath();

  if (!targetPath || !fs.existsSync(targetPath)) {
    throw new Error(
      "Could not locate Super Mega Pump source repository. Pass a folder path or set PUMP_SELF_REPO_PATH.",
    );
  }

  const info = await inspectGitRepo(targetPath);
  const proj = store.upsertProject({
    name: "Super Mega Pump",
    rootPath: info.rootPath,
    gitRemote: info.gitRemote,
    defaultBranch: info.defaultBranch,
    isSelfRepo: true,
  });
  store.deduplicateProjectsByRootPath();
  return store.getProject(proj.id) ?? proj;
}
