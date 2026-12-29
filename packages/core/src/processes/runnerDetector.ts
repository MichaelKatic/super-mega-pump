import fs from "node:fs";
import path from "node:path";
import type {
  CommandShortcut,
  ProcessCategory,
  ProjectRunnersSnapshot,
  RunnerKind,
} from "@pump/shared";
import { findExecutable } from "../providers/claudeAdapter.js";

function classifyScriptCategory(name: string, cmdBody = ""): ProcessCategory {
  const n = name.toLowerCase();
  const b = cmdBody.toLowerCase();
  if (
    /^(dev|start|serve|preview|watch)(:|$)/.test(n) ||
    /\b(vite|next dev|nodemon|tsx watch|uvicorn|runserver)\b/.test(b)
  ) {
    return "server";
  }
  if (
    /^(test|e2e|spec|unit|integration|typecheck|lint|check)(:|$)/.test(n) ||
    /\b(vitest|jest|pytest|mocha|playwright)\b/.test(b)
  ) {
    return "test";
  }
  if (/^(build|compile|package|make|dist|bundle)(:|$)/.test(n)) {
    return "build";
  }
  return "other";
}

export function detectRunnerKindFromCommand(commandLine: string): RunnerKind {
  const lower = commandLine.trim().toLowerCase();
  const first = lower.split(/\s+/)[0] ?? "";
  if (first === "pnpm" || first.endsWith("\\pnpm.cmd") || first.endsWith("/pnpm")) return "pnpm";
  if (first === "npm" || first.endsWith("\\npm.cmd") || first.endsWith("/npm")) return "npm";
  if (first === "yarn" || first.endsWith("\\yarn.cmd") || first.endsWith("/yarn")) return "yarn";
  if (first === "bun") return "bun";
  if (first === "uv") return "uv";
  if (first === "python" || first === "python3" || first === "pytest") return "python";
  if (first === "cargo") return "cargo";
  if (first === "go") return "go";
  if (first === "dotnet") return "dotnet";
  if (first === "docker" || first === "docker-compose") return "docker";
  if (first === "make") return "make";
  if (first === "rojo") return "rojo";
  return "custom";
}

function jsRunnerArgs(runner: RunnerKind, scriptName: string): string[] {
  if (runner === "npm") {
    return scriptName === "test" || scriptName === "start"
      ? [scriptName]
      : ["run", scriptName];
  }
  if (runner === "pnpm" || runner === "yarn" || runner === "bun") {
    return ["run", scriptName];
  }
  return ["run", scriptName];
}

export async function detectProjectRunners(
  projectId: string,
  rootPath: string,
): Promise<ProjectRunnersSnapshot> {
  const availableSet = new Set<RunnerKind>();
  const shortcuts: CommandShortcut[] = [];
  let primaryRunner: RunnerKind | null = null;

  const [hasNpm, hasPnpm, hasYarn, hasBun, hasPython, hasUv, hasCargo, hasGo, hasDotnet, hasDocker, hasMake] =
    await Promise.all([
      findExecutable("npm"),
      findExecutable("pnpm"),
      findExecutable("yarn"),
      findExecutable("bun"),
      findExecutable(process.platform === "win32" ? "python" : "python3"),
      findExecutable("uv"),
      findExecutable("cargo"),
      findExecutable("go"),
      findExecutable("dotnet"),
      findExecutable("docker"),
      findExecutable("make"),
    ]);

  if (hasNpm) availableSet.add("npm");
  if (hasPnpm) availableSet.add("pnpm");
  if (hasYarn) availableSet.add("yarn");
  if (hasBun) availableSet.add("bun");
  if (hasPython) availableSet.add("python");
  if (hasUv) availableSet.add("uv");
  if (hasCargo) availableSet.add("cargo");
  if (hasGo) availableSet.add("go");
  if (hasDotnet) availableSet.add("dotnet");
  if (hasDocker) availableSet.add("docker");
  if (hasMake) availableSet.add("make");

  // 1. Node / JS package.json detection
  const pkgPath = path.join(rootPath, "package.json");
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
        packageManager?: string;
        scripts?: Record<string, string>;
      };

      let jsRunner: RunnerKind = "npm";
      if (fs.existsSync(path.join(rootPath, "pnpm-lock.yaml"))) {
        jsRunner = "pnpm";
      } else if (fs.existsSync(path.join(rootPath, "bun.lockb")) || fs.existsSync(path.join(rootPath, "bun.lock"))) {
        jsRunner = "bun";
      } else if (fs.existsSync(path.join(rootPath, "yarn.lock"))) {
        jsRunner = "yarn";
      } else if (fs.existsSync(path.join(rootPath, "package-lock.json"))) {
        jsRunner = "npm";
      } else if (typeof pkg.packageManager === "string") {
        if (pkg.packageManager.startsWith("pnpm")) jsRunner = "pnpm";
        else if (pkg.packageManager.startsWith("yarn")) jsRunner = "yarn";
        else if (pkg.packageManager.startsWith("bun")) jsRunner = "bun";
      }

      if (!availableSet.has(jsRunner) && availableSet.has("npm")) {
        jsRunner = "npm";
      }
      availableSet.add(jsRunner);
      primaryRunner = primaryRunner ?? jsRunner;

      const scripts = pkg.scripts ?? {};
      for (const [name, body] of Object.entries(scripts)) {
        const args = jsRunnerArgs(jsRunner, name);
        shortcuts.push({
          id: `pkg:${jsRunner}:${name}`,
          projectId,
          label: name,
          command: jsRunner,
          args,
          commandLine: `${jsRunner} ${args.join(" ")}`,
          runnerKind: jsRunner,
          category: classifyScriptCategory(name, body),
          source: "package.json",
        });
      }
    } catch {
      // Ignore malformed package.json
    }
  }

  // 2. Python / uv
  const hasPyproject = fs.existsSync(path.join(rootPath, "pyproject.toml"));
  const hasReqs = fs.existsSync(path.join(rootPath, "requirements.txt"));
  const hasManagePy = fs.existsSync(path.join(rootPath, "manage.py"));
  if (hasPyproject || hasReqs || hasManagePy) {
    const pyRunner: RunnerKind =
      fs.existsSync(path.join(rootPath, "uv.lock")) || hasUv ? "uv" : "python";
    availableSet.add(pyRunner);
    primaryRunner = primaryRunner ?? pyRunner;

    if (hasManagePy) {
      const cmd = pyRunner === "uv" ? "uv" : process.platform === "win32" ? "python" : "python3";
      const args = pyRunner === "uv" ? ["run", "python", "manage.py", "runserver"] : ["manage.py", "runserver"];
      shortcuts.push({
        id: "py:runserver",
        projectId,
        label: "runserver",
        command: cmd,
        args,
        commandLine: `${cmd} ${args.join(" ")}`,
        runnerKind: pyRunner,
        category: "server",
        source: "manage.py",
      });
    }

    const pytestCmd = pyRunner === "uv" ? "uv" : process.platform === "win32" ? "python" : "python3";
    const pytestArgs = pyRunner === "uv" ? ["run", "pytest"] : ["-m", "pytest"];
    shortcuts.push({
      id: "py:pytest",
      projectId,
      label: "pytest",
      command: pytestCmd,
      args: pytestArgs,
      commandLine: `${pytestCmd} ${pytestArgs.join(" ")}`,
      runnerKind: pyRunner,
      category: "test",
      source: hasPyproject ? "pyproject.toml" : "requirements.txt",
    });
  }

  // 3. Rust (Cargo.toml)
  if (fs.existsSync(path.join(rootPath, "Cargo.toml"))) {
    availableSet.add("cargo");
    primaryRunner = primaryRunner ?? "cargo";
    shortcuts.push(
      {
        id: "cargo:run",
        projectId,
        label: "cargo run",
        command: "cargo",
        args: ["run"],
        commandLine: "cargo run",
        runnerKind: "cargo",
        category: "server",
        source: "Cargo.toml",
      },
      {
        id: "cargo:test",
        projectId,
        label: "cargo test",
        command: "cargo",
        args: ["test"],
        commandLine: "cargo test",
        runnerKind: "cargo",
        category: "test",
        source: "Cargo.toml",
      },
      {
        id: "cargo:build",
        projectId,
        label: "cargo build",
        command: "cargo",
        args: ["build"],
        commandLine: "cargo build",
        runnerKind: "cargo",
        category: "build",
        source: "Cargo.toml",
      },
    );
  }

  // 4. Go (go.mod)
  if (fs.existsSync(path.join(rootPath, "go.mod"))) {
    availableSet.add("go");
    primaryRunner = primaryRunner ?? "go";
    shortcuts.push(
      {
        id: "go:run",
        projectId,
        label: "go run .",
        command: "go",
        args: ["run", "."],
        commandLine: "go run .",
        runnerKind: "go",
        category: "server",
        source: "go.mod",
      },
      {
        id: "go:test",
        projectId,
        label: "go test",
        command: "go",
        args: ["test", "./..."],
        commandLine: "go test ./...",
        runnerKind: "go",
        category: "test",
        source: "go.mod",
      },
    );
  }

  // 5. .NET (*.csproj / *.sln)
  try {
    const entries = fs.readdirSync(rootPath);
    if (entries.some((f) => f.endsWith(".csproj") || f.endsWith(".sln"))) {
      availableSet.add("dotnet");
      primaryRunner = primaryRunner ?? "dotnet";
      shortcuts.push(
        {
          id: "dotnet:run",
          projectId,
          label: "dotnet run",
          command: "dotnet",
          args: ["run"],
          commandLine: "dotnet run",
          runnerKind: "dotnet",
          category: "server",
          source: ".NET project",
        },
        {
          id: "dotnet:test",
          projectId,
          label: "dotnet test",
          command: "dotnet",
          args: ["test"],
          commandLine: "dotnet test",
          runnerKind: "dotnet",
          category: "test",
          source: ".NET project",
        },
      );
    }
  } catch {
    // Ignore read errors
  }

  // 6. Docker Compose
  if (
    fs.existsSync(path.join(rootPath, "docker-compose.yml")) ||
    fs.existsSync(path.join(rootPath, "docker-compose.yaml")) ||
    fs.existsSync(path.join(rootPath, "compose.yml")) ||
    fs.existsSync(path.join(rootPath, "compose.yaml"))
  ) {
    availableSet.add("docker");
    primaryRunner = primaryRunner ?? "docker";
    shortcuts.push(
      {
        id: "docker:up",
        projectId,
        label: "compose up",
        command: "docker",
        args: ["compose", "up"],
        commandLine: "docker compose up",
        runnerKind: "docker",
        category: "server",
        source: "compose.yml",
      },
      {
        id: "docker:down",
        projectId,
        label: "compose down",
        command: "docker",
        args: ["compose", "down"],
        commandLine: "docker compose down",
        runnerKind: "docker",
        category: "other",
        source: "compose.yml",
      },
    );
  }

  // 7. Rojo (Roblox) projects: *.project.json
  try {
    const projectFiles = fs
      .readdirSync(rootPath)
      .filter((f) => f.endsWith(".project.json"));
    if (projectFiles.length > 0) {
      availableSet.add("rojo");
      primaryRunner = primaryRunner ?? "rojo";
      for (const file of projectFiles) {
        const suffix = file === "default.project.json" ? [] : [file];
        const tag = suffix.length ? ` ${file}` : "";
        shortcuts.push({
            id: `rojo:serve:${file}`,
            projectId,
            label: `rojo serve${tag}`,
            command: "rojo",
            args: ["serve", ...suffix],
            commandLine: ["rojo", "serve", ...suffix].join(" "),
            runnerKind: "rojo",
            category: "server",
            source: file,
        });
      }
    }
  } catch {
    // Ignore read errors
  }

  // 8. Local web servers: serve.py / server.py / *_server.py in the root, tools/ or scripts/
  {
    const pyCmd = process.platform === "win32" ? "python" : "python3";
    const dirs = [""];
    for (const top of ["tools", "scripts"]) {
      try {
        for (const e of fs.readdirSync(path.join(rootPath, top), { withFileTypes: true })) {
          if (e.isDirectory()) dirs.push(path.join(top, e.name));
        }
        dirs.push(top);
      } catch {
        // folder absent
      }
    }
    for (const rel of dirs) {
      let files: string[] = [];
      try {
        files = fs.readdirSync(path.join(rootPath, rel));
      } catch {
        continue;
      }
      for (const f of files) {
        if (!/^(serve|server|.+_server)\.py$/i.test(f)) continue;
        const relFile = (rel ? path.join(rel, f) : f).split(path.sep).join("/");
        const owner = rel ? path.basename(rel) : "";
        availableSet.add("python");
        shortcuts.push({
          id: `py:server:${relFile}`,
          projectId,
          label: f === "serve.py" && owner ? `${owner} website` : relFile,
          command: pyCmd,
          args: [relFile],
          commandLine: `${pyCmd} ${relFile}`,
          runnerKind: "python",
          category: "server",
          source: relFile,
        });
      }
    }
  }

  // Sort shortcuts: server -> test -> build -> other
  const order: Record<ProcessCategory, number> = {
    server: 0,
    test: 1,
    build: 2,
    other: 3,
  };
  shortcuts.sort((a, b) => order[a.category] - order[b.category]);

  return {
    projectId,
    primaryRunner,
    availableRunners: Array.from(availableSet),
    shortcuts,
  };
}
