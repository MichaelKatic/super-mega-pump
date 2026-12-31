import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
  AccountProfileManager,
  AiNotesManager,
  MASTER_NOTES_FILENAME,
  ModelRoutingManager,
  MultiToolCollector,
  ProcessManager,
  PumpStore,
  ToolPolicyManager,
  detectProjectRunners,
  detectSelfRepoPath,
  getFileDiff,
  getProjectChanges,
  inspectGitRepo,
  openPumpDatabase,
  openSessionInOriginTool,
  parseClaudeStreamLine,
  runQuickReview,
  sanitizeExternalSessionId,
  startPumpDaemon,
} from "../index.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, {
        recursive: true,
        force: true,
        maxRetries: 20,
        retryDelay: 150,
      });
    } catch {
      // Ignore transient Windows directory handle lock in temp cleanup
    }
  }
});

describe("PumpStore + AccountProfileManager", () => {
  it("stores projects, isolated account dirs, journal events, and FTS5 search", () => {
    const tmp = makeTempDir("pump-db-");
    const db = openPumpDatabase(path.join(tmp, "test.db"));
    const store = new PumpStore(db);
    const profiles = new AccountProfileManager(store, path.join(tmp, "profiles"));

    const work = profiles.create({ provider: "claude", label: "Work" });
    const personal = profiles.create({ provider: "claude", label: "Personal" });
    expect(work.isDefault).toBe(true);
    expect(personal.isDefault).toBe(false);

    const workEnv = profiles.resolveEnv("claude", work);
    const personalEnv = profiles.resolveEnv("claude", personal);
    expect(workEnv.CLAUDE_CONFIG_DIR).toBe(work.configDir);
    expect(personalEnv.CLAUDE_CONFIG_DIR).toBe(personal.configDir);
    expect(workEnv.CLAUDE_CONFIG_DIR).not.toBe(personalEnv.CLAUDE_CONFIG_DIR);

    const project = store.upsertProject({
      name: "demo",
      rootPath: path.join(tmp, "demo"),
    });
    const session = store.createSession({
      projectId: project.id,
      provider: "claude",
      accountId: work.id,
      title: "Fix authentication bug",
      cwd: project.rootPath,
    });

    const ev1 = store.appendEvent(session.id, "user_message", {
      text: "Investigate token refresh race condition",
    });
    const ev2 = store.appendEvent(session.id, "assistant_message", {
      text: "Fixed the refresh lock in authClient.ts",
    });

    expect(ev1.seq).toBe(1);
    expect(ev2.seq).toBe(2);

    const reloaded = store.getSession(session.id)!;
    expect(reloaded.lastEventSeq).toBe(2);

    const hits = store.searchSessions("refresh");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.sessionId).toBe(session.id);

    db.close();
  });
});

describe("parseClaudeStreamLine", () => {
  it("parses system init, text deltas, Edit files_touched, AskUserQuestion, and result", () => {
    const init = parseClaudeStreamLine(
      JSON.stringify({ type: "system", subtype: "init", session_id: "sess-123" }),
    );
    expect(init.some((i) => i.type === "external_session")).toBe(true);

    const delta = parseClaudeStreamLine(
      JSON.stringify({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          delta: { type: "text_delta", text: "Hello" },
        },
      }),
    );
    expect(delta[0]?.eventType).toBe("text_delta");

    const editAndQuestion = parseClaudeStreamLine(
      JSON.stringify({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "t1",
              name: "Edit",
              input: { file_path: "src/app.ts" },
            },
            {
              type: "tool_use",
              id: "t2",
              name: "AskUserQuestion",
              input: {
                questions: [
                  {
                    question: "Pick a bundler",
                    options: [{ label: "Vite" }, { label: "esbuild" }],
                  },
                ],
              },
            },
          ],
        },
      }),
    );

    expect(editAndQuestion.some((e) => e.eventType === "files_touched")).toBe(
      true,
    );
    expect(editAndQuestion.some((e) => e.eventType === "question_prompt")).toBe(
      true,
    );
  });
});

describe("gitService", () => {
  it("inspects repo changes, diffs, and quick PR review", async () => {
    const repo = makeTempDir("pump-git-");
    execFileSync("git", ["init", "-b", "feature/quick-review"], { cwd: repo });
    execFileSync("git", ["config", "user.email", "test@example.com"], {
      cwd: repo,
    });
    execFileSync("git", ["config", "user.name", "Test User"], { cwd: repo });

    const filePath = path.join(repo, "index.ts");
    fs.writeFileSync(filePath, "export const x = 1;\n");
    execFileSync("git", ["add", "."], { cwd: repo });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repo });

    fs.writeFileSync(filePath, "export const x = 2;\nconsole.log(x);\n");

    const info = await inspectGitRepo(repo);
    expect(info.isGitRepo).toBe(true);
    expect(info.defaultBranch).toBe("feature/quick-review");

    const changes = await getProjectChanges("proj-1", repo, ["index.ts"]);
    expect(changes.files).toHaveLength(1);
    expect(changes.files[0]?.touchedInSession).toBe(true);
    expect(changes.files[0]?.additions).toBe(2);

    const diff = await getFileDiff(repo, "index.ts");
    expect(diff.oldContent).toContain("x = 1");
    expect(diff.newContent).toContain("x = 2");

    const review = await runQuickReview("proj-1", repo);
    expect(review.warnings.some((w) => w.includes("console.log"))).toBe(true);
    expect(review.prTitleDraft).toBe("Feature quick review");
  });
});

describe("ToolPolicyManager", () => {
  it("detects machine tools and enforces global + per-session overrides", async () => {
    const tmp = makeTempDir("pump-tools-");
    const db = openPumpDatabase(path.join(tmp, "test.db"));
    try {
      const store = new PumpStore(db);
      const manager = new ToolPolicyManager(store, tmp);

      const catalog = await manager.getCatalog(true);
      const gitTool = catalog.find((t) => t.id === "cli:git");
      expect(gitTool?.installed).toBe(true);

      await manager.addCustomCli({
        name: "Unity Batch",
        command: "Unity",
        description: "Headless Unity",
      });
      await manager.addCustomMcp({
        name: "unity-mcp",
        command: "npx",
        args: ["-y", "unity-mcp"],
      });
      await manager.addCustomMcp({
        name: "aws-mcp",
        command: "npx",
        args: ["-y", "aws-mcp"],
      });

      // Globally disable WebSearch and aws-mcp
      await manager.setGlobal("native:web", false);
      await manager.setGlobal("mcp:aws-mcp", false);

      // For session-1, re-enable WebSearch and disable Edit
      await manager.setSessionOverride("session-1", "native:web", true);
      await manager.setSessionOverride("session-1", "native:edit", false);
      await manager.setSessionOverride("session-1", "cli:aws", false);

      const effective = await manager.getEffectivePolicy("session-1");
      const webItem = effective.tools.find((t) => t.id === "native:web");
      const editItem = effective.tools.find((t) => t.id === "native:edit");
      expect(webItem?.enabled).toBe(true);
      expect(webItem?.overridden).toBe(true);
      expect(editItem?.enabled).toBe(false);

      const compiled = await manager.buildClaudeToolArgs("session-1");
      expect(compiled.disallowedTools).toContain("Edit");
      expect(compiled.disallowedTools).toContain("Bash(aws *)");
      expect(compiled.disallowedTools).not.toContain("WebSearch");

      const mcpJson = JSON.parse(
        fs.readFileSync(compiled.mcpConfigPath!, "utf8"),
      ) as { mcpServers: Record<string, unknown> };
      expect(mcpJson.mcpServers["unity-mcp"]).toBeDefined();
      expect(mcpJson.mcpServers["aws-mcp"]).toBeUndefined();

      await manager.resetSession("session-1");
      const resetEffective = await manager.getEffectivePolicy("session-1");
      expect(resetEffective.tools.some((t) => t.overridden)).toBe(false);

      // Auto-detect project tools (pnpm, docker, project .mcp.json) and flag live tool calls
      const projDir = makeTempDir("pump-tool-proj-");
      fs.writeFileSync(path.join(projDir, "package.json"), JSON.stringify({ name: "demo" }));
      fs.writeFileSync(path.join(projDir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
      fs.writeFileSync(path.join(projDir, "Dockerfile"), "FROM node:22\n");
      fs.writeFileSync(
        path.join(projDir, ".mcp.json"),
        JSON.stringify({
          mcpServers: {
            "proj-sqlite": { command: "npx", args: ["-y", "sqlite-mcp"] },
          },
        }),
      );
      const proj = store.upsertProject({ name: "demo", rootPath: projDir });
      manager.scanProjectTools(proj.id, projDir, true);
      manager.flagToolCall(proj.id, "Bash", { command: "git status && pnpm test" });
      manager.flagToolCall(proj.id, "Edit", { file_path: "index.ts" });
      manager.flagToolCall(proj.id, "mcp__proj-sqlite__query", {});

      const projPolicy = await manager.getEffectivePolicy(undefined, proj.id);
      const pnpmItem = projPolicy.tools.find((t) => t.id === "cli:pnpm");
      const dockerItem = projPolicy.tools.find((t) => t.id === "cli:docker");
      const gitItem = projPolicy.tools.find((t) => t.id === "cli:git");
      const editUsed = projPolicy.tools.find((t) => t.id === "native:edit");
      const projMcp = projPolicy.tools.find((t) => t.id === "mcp:proj-sqlite");

      expect(pnpmItem?.detectedInProject).toBe(true);
      expect(pnpmItem?.usedInProject).toBe(true);
      expect(dockerItem?.detectedInProject).toBe(true);
      expect(gitItem?.usedInProject).toBe(true);
      expect(editUsed?.usedInProject).toBe(true);
      expect(editUsed?.projectUsageCount).toBe(1);
      expect(projMcp?.detectedInProject).toBe(true);
      expect(projMcp?.usedInProject).toBe(true);
    } finally {
      db.close();
    }
  }, 15000);
});

describe("detectProjectRunners + ProcessManager", () => {
  it("auto-detects pnpm/npm/cargo shortcuts and manages server + chat processes", async () => {
    const proj = makeTempDir("pump-runner-");
    fs.writeFileSync(
      path.join(proj, "package.json"),
      JSON.stringify({
        name: "demo-app",
        scripts: {
          dev: "vite",
          test: "vitest run",
          build: "tsc",
        },
      }),
    );
    fs.writeFileSync(path.join(proj, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");

    const snap = await detectProjectRunners("p1", proj);
    expect(snap.primaryRunner).toBe("pnpm");
    expect(snap.shortcuts.find((s) => s.label === "dev")?.category).toBe("server");
    expect(snap.shortcuts.find((s) => s.label === "test")?.category).toBe("test");
    expect(snap.shortcuts.find((s) => s.label === "build")?.category).toBe("build");

    const pm = new ProcessManager(
      () => {},
      () => {},
    );

    try {
      const serverScript = path.join(proj, "server.mjs");
      fs.writeFileSync(
        serverScript,
        "console.log('Listening on http://localhost:4321'); setInterval(() => {}, 1000);\n",
      );

      const proc = pm.start({
        projectId: "p1",
        cwd: proj,
        command: process.execPath,
        args: [serverScript],
        label: "dev server",
        runnerKind: "pnpm",
        category: "server",
      });

      const deadline = Date.now() + 4000;
      while (
        Date.now() < deadline &&
        pm.getLogs(proc.id).process.urls.length === 0
      ) {
        await new Promise((r) => setTimeout(r, 50));
      }
      const logsRes = pm.getLogs(proc.id);
      expect(logsRes.process.urls).toContain("http://localhost:4321");

      const stopped = await pm.stop(proc.id);
      expect(stopped.status).toBe("stopped");

      pm.recordChatToolStart({
        toolId: "tool-99",
        projectId: "p1",
        sessionId: "sess-99",
        sessionTitle: "Build API",
        cwd: proj,
        commandLine: "npm run dev",
      });
      expect(
        pm.list("p1").some((p) => p.origin === "chat_agent" && p.runnerKind === "npm"),
      ).toBe(true);

      pm.recordChatToolFinish({
        toolId: "tool-99",
        isError: false,
        output: "http://127.0.0.1:3000",
      });
      const chatProc = pm.list("p1").find((p) => p.origin === "chat_agent");
      expect(chatProc?.urls).toContain("http://127.0.0.1:3000");
    } finally {
      await pm.stopAll();
    }
  }, 15000);
});

describe("ModelRoutingManager + Cost Estimator", () => {
  it("seeds locked + custom tasks, computes 10% of $200 plan spend, and projects model swap impact", () => {
    const tmp = makeTempDir("pump-models-");
    const db = openPumpDatabase(path.join(tmp, "test.db"));
    try {
      const store = new PumpStore(db);
      const router = new ModelRoutingManager(store);

      const tasks = router.listTasks();
      expect(tasks.some((t) => t.id === "task:pump_routing" && t.locked)).toBe(true);
      expect(tasks.some((t) => t.id === "task:ai_notes" && t.locked)).toBe(true);

      // Cannot delete locked tasks
      router.removeTask("task:pump_routing");
      expect(router.listTasks().some((t) => t.id === "task:pump_routing")).toBe(true);

      // Add and remove custom task
      router.addTask({ label: "DB Migrations", modelId: "claude:sonnet" });
      const added = router.listTasks().find((t) => t.label === "DB Migrations");
      expect(added).toBeDefined();
      router.removeTask(added!.id);

      const cliStatuses = [
        {
          provider: "claude" as const,
          displayName: "Claude Code",
          installed: true,
          supportedInMilestone1: true,
        },
      ];

      // 10% of $200 Claude Max plan = $20.00 attributed across Claude tasks
      router.updatePlan(
        {
          provider: "claude",
          planName: "Claude Max",
          monthlyCostUsd: 200,
          utilizationPct: 10,
        },
        cliStatuses,
      );
      router.updatePlan(
        {
          provider: "agy",
          planName: "Google AI Ultra",
          monthlyCostUsd: 99.99,
          utilizationPct: 4,
        },
        cliStatuses,
      );

      // Recording pay-as-you-go API cost from CLI turns must NOT inflate subscription utilization spend
      store.recordUsage({
        sessionId: "sess-api-cost",
        taskId: "task:pump_routing",
        provider: "claude",
        modelId: "claude:sonnet",
        tokensUsed: 500_000,
        costUsd: 472.91,
      });

      const baseline = router.estimateCost(cliStatuses);
      // 99.99 rounded to 100 -> 200 (claude) + 20 (codex default) + 100 (agy) = 320
      expect(baseline.totalMonthlyPlanBudgetUsd).toBe(320);
      // 200*10% + 20*0% + 100*4% = $24 used of $320 = 7.5% (API ledger cost ignored)
      expect(baseline.planUsedUsd).toBe(24);
      expect(baseline.planUtilizationPct).toBe(7.5);
      expect(baseline.currentEstimatedSpendUsd).toBeCloseTo(24, 1);

      // Swapping auto_code_review from claude:fable (2.0x) to agy:gemini-3-nano (0.08x) should drop projected spend
      const draft = router.estimateCost(cliStatuses, {
        "task:auto_code_review": "agy:gemini-3-nano",
      });
      expect(draft.projectedSpendUsd).toBeLessThan(draft.currentEstimatedSpendUsd);
      expect(draft.deltaUsd).toBeLessThan(0);
    } finally {
      db.close();
    }
  });
});

describe("AiNotesManager + detectSelfRepoPath", () => {
  it("generates AI_TOOLING.pump.md, detects SHA-256 drift, and catches contradicting rules", () => {
    const tmp = makeTempDir("pump-notes-");
    const repo = makeTempDir("pump-proj-");
    const db = openPumpDatabase(path.join(tmp, "test.db"));
    try {
      const store = new PumpStore(db);
      fs.writeFileSync(path.join(repo, "CLAUDE.md"), "# Project Rules\nAlways use pnpm.\n");
      fs.writeFileSync(path.join(repo, "AGENTS.md"), "# Agent Notes\nRun vitest.\n");

      const project = store.upsertProject({
        name: "notes-demo",
        rootPath: repo,
      });

      const notes = new AiNotesManager(store, () => "Gemini 3 Flash");
      const initial = notes.getProjectState(project.id);

      expect(fs.existsSync(path.join(repo, MASTER_NOTES_FILENAME))).toBe(true);
      expect(initial.references).toHaveLength(2);
      expect(initial.needsRegeneration).toBe(false);
      expect(initial.masterContent).toContain("Always use pnpm.");

      // Modify CLAUDE.md on disk -> SHA-256 mismatch flags needsRegeneration
      fs.writeFileSync(
        path.join(repo, "CLAUDE.md"),
        "# Project Rules\nAlways use pnpm and strict TS.\n",
      );
      const drifted = notes.getProjectState(project.id);
      expect(drifted.needsRegeneration).toBe(true);
      expect(
        drifted.references.find((r) => r.relativePath === "CLAUDE.md")?.changedOnDisk,
      ).toBe(true);

      // Add a user rule request
      notes.applyChange({
        projectId: project.id,
        requestText: "Always use Tailwind v4 utility classes",
      });

      // Send a contradicting request -> requiresConfirmation = true
      const proposal = notes.proposeChange(
        project.id,
        "Never use Tailwind v4 utility classes, use CSS modules instead",
      );
      expect(proposal.requiresConfirmation).toBe(true);
      expect(proposal.conflictingRules).toHaveLength(1);

      // Confirm removal + append new rule -> regenerates AI_TOOLING.pump.md
      const afterConfirm = notes.applyChange({
        projectId: project.id,
        requestText: proposal.pendingRequestText,
        removeRuleIds: proposal.conflictingRules.map((r) => r.id),
      });
      expect(afterConfirm.masterContent).toContain("Never use Tailwind v4 utility classes");
      expect(afterConfirm.rules.find((r) => r.id === proposal.conflictingRules[0]!.id)?.active).toBe(false);

      // Self repo detection finds this monorepo root
      const selfPath = detectSelfRepoPath();
      expect(selfPath).not.toBeNull();
    } finally {
      db.close();
    }
  });
});

describe("MultiToolCollector + Folders + Starring + DragDrop Ordering", () => {
  it("scrapes Claude, Antigravity, and Codex logs for a project and sorts starred/reordered folders", async () => {
    const tmp = makeTempDir("pump-scrape-");
    const projDir = makeTempDir("pump-alien-");
    const claudeRoot = path.join(tmp, "claude_projects");
    const agyRoot = path.join(tmp, "antigravity_brain");
    const codexRoot = path.join(tmp, "codex_sessions");
    const geminiRoot = path.join(tmp, "gemini_tmp");

    // 1. Mock Claude Code conversation
    const claudeSub = path.join(claudeRoot, "C--Stuff-Workspace-alien");
    fs.mkdirSync(claudeSub, { recursive: true });
    fs.writeFileSync(
      path.join(claudeSub, "claude-sess-1.jsonl"),
      [
        JSON.stringify({
          type: "user",
          cwd: projDir,
          sessionId: "claude-sess-1",
          timestamp: "2026-12-13T10:00:00Z",
          message: { content: "Build Alien Ant Farm movement" },
        }),
        JSON.stringify({
          type: "assistant",
          cwd: projDir,
          sessionId: "claude-sess-1",
          timestamp: "2026-12-13T10:01:00Z",
          message: { content: [{ type: "text", text: "Added ant spline controller." }] },
        }),
      ].join("\n"),
    );

    // 2. Mock Antigravity conversation (transcript.jsonl + transcript_full.jsonl)
    const agyConvDir = path.join(agyRoot, "agy-conv-42", ".system_generated", "logs");
    fs.mkdirSync(agyConvDir, { recursive: true });
    fs.writeFileSync(
      path.join(agyConvDir, "transcript.jsonl"),
      [
        JSON.stringify({
          step_index: 0,
          type: "USER_INPUT",
          created_at: "2026-12-13T11:00:00Z",
          content: `<USER_REQUEST>\nScaffold level loader in ${projDir}\n</USER_REQUEST>`,
        }),
        JSON.stringify({
          step_index: 1,
          type: "PLANNER_RESPONSE",
          created_at: "2026-12-13T11:01:00Z",
          content: "Truncated...",
          truncated_fields: ["content"],
          tool_calls: [{ name: "write_file", args: { Path: path.join(projDir, "level.ts") } }],
        }),
      ].join("\n"),
    );
    fs.writeFileSync(
      path.join(agyConvDir, "transcript_full.jsonl"),
      JSON.stringify({
        step_index: 1,
        content: "Full Antigravity response: Created level.ts loader.",
      }),
    );

    // 3. Mock Codex rollout conversation
    const codexSub = path.join(codexRoot, "2026", "12", "13");
    fs.mkdirSync(codexSub, { recursive: true });
    fs.writeFileSync(
      path.join(codexSub, "rollout-1.jsonl"),
      [
        JSON.stringify({
          type: "session_meta",
          payload: { id: "codex-sess-7", cwd: projDir, timestamp: "2026-12-13T12:00:00Z" },
        }),
        JSON.stringify({
          type: "event_msg",
          payload: { type: "user_message", message: "Optimize pathfinding grid" },
        }),
        JSON.stringify({
          type: "event_msg",
          payload: { type: "agent_message", message: "Switched to A* min-heap." },
        }),
      ].join("\n"),
    );

    // 1b. Claude Code SDK healthcheck probe ("reply OK") — must be ignored as noise
    fs.writeFileSync(
      path.join(claudeRoot, "claude-probe-noise.jsonl"),
      [
        JSON.stringify({
          type: "user",
          sessionId: "claude-probe-noise",
          cwd: projDir,
          promptSource: "sdk",
          message: { role: "user", content: "reply OK\n" },
        }),
        JSON.stringify({
          type: "assistant",
          sessionId: "claude-probe-noise",
          message: { role: "assistant", content: "You've hit your monthly spend limit" },
        }),
      ].join("\n"),
    );

    const db = openPumpDatabase(path.join(tmp, "test.db"));
    try {
      const store = new PumpStore(db);
      const collector = new MultiToolCollector(store, () => {}, {
        claudeProjectsDir: claudeRoot,
        antigravityBrainDir: agyRoot,
        codexSessionsDir: codexRoot,
        geminiTmpDir: geminiRoot,
      });

      const discovered = await collector.discoverExternalProjects();
      expect(discovered.length).toBeGreaterThanOrEqual(1);
      const hit = discovered.find((d) =>
        d.rootPath.toLowerCase() === path.resolve(projDir).toLowerCase(),
      );
      expect(hit?.origins).toEqual(
        expect.arrayContaining(["claude_code", "antigravity", "codex"]),
      );

      const proj = store.upsertProject({ name: "alien", rootPath: projDir });
      const scanRes = await collector.scanForProject(proj);
      expect(scanRes.importedCount).toBe(3);

      const imported = store.listSessions(proj.id);
      expect(imported.some((s) => s.originTool === "claude_code")).toBe(true);
      expect(imported.some((s) => s.originTool === "antigravity")).toBe(true);
      expect(imported.some((s) => s.originTool === "codex")).toBe(true);

      const agySess = imported.find((s) => s.originTool === "antigravity")!;
      const agyEvents = store.getEvents(agySess.id);
      expect(agyEvents[0]?.payload.text).toContain("Scaffold level loader");
      expect(agyEvents[1]?.payload.text).toContain("Full Antigravity response");

      // Test subfolders, starring at top, and drag-and-drop ordering
      const folder = store.createFolder({ projectId: proj.id, name: "Gameplay" });
      const s1 = imported[0]!;
      const s2 = imported[1]!;
      const s3 = imported[2]!;

      store.moveAndReorderSessions(s1.id, folder.id, [s2.id, s1.id]);
      store.moveAndReorderSessions(s2.id, folder.id, [s2.id, s1.id]);
      store.updateSession(s1.id, { starred: true });

      const sorted = store
        .listSessions(proj.id)
        .filter((s) => s.folderId === folder.id);
      // Starred s1 rises above s2 even though s2 had sortOrder 1
      expect(sorted[0]?.id).toBe(s1.id);
      expect(sorted[1]?.id).toBe(s2.id);
      expect(s3.folderId).toBeNull();

      // Verify pruneNoiseSessions removes previously imported "reply OK" and auto-titler sessions
      const noisy = store.createSession({
        projectId: proj.id,
        provider: "claude",
        title: "reply OK",
        cwd: projDir,
        source: "external_cli",
        originTool: "claude_code",
      });
      const titlerByTitle = store.createSession({
        projectId: proj.id,
        provider: "claude",
        title: "Write a short, specific title (3 to 7 words) for the conversation below.",
        cwd: projDir,
        source: "external_cli",
        originTool: "claude_code",
      });
      const titlerAlreadyRenamed = store.createSession({
        projectId: proj.id,
        provider: "claude",
        title: "Stuck chats backup and daemon abort",
        cwd: projDir,
        source: "external_cli",
        originTool: "claude_code",
      });
      store.appendEvent(titlerAlreadyRenamed.id, "user_message", {
        text: "Write a short, specific title (3 to 7 words) for the conversation below.\nNo quotes, no trailing punctuation.",
        importedFrom: "claude_code",
      });
      store.appendEvent(titlerAlreadyRenamed.id, "assistant_message", {
        text: "Stuck chats backup and daemon abort",
        importedFrom: "claude_code",
      });
      // Real conversation discussing the titler bug must NOT be pruned
      const realDiscussingBug = store.createSession({
        projectId: proj.id,
        provider: "claude",
        title: "Fix duplicate title sessions",
        cwd: projDir,
        source: "external_cli",
        originTool: "claude_code",
      });
      store.appendEvent(realDiscussingBug.id, "user_message", {
        text: "Why do I see Write a short, specific title (3 to 7 words) everywhere?",
        importedFrom: "claude_code",
      });

      expect(store.pruneNoiseSessions()).toBe(3);
      expect(store.getSession(noisy.id)).toBeNull();
      expect(store.getSession(titlerByTitle.id)).toBeNull();
      expect(store.getSession(titlerAlreadyRenamed.id)).toBeNull();
      expect(store.getSession(realDiscussingBug.id)).not.toBeNull();
    } finally {
      db.close();
    }
  });
});

describe("Security, RPC Auth, and Port Fallback", () => {
  it("blocks path traversal in getFileDiff and command injection in openSessionInOriginTool", async () => {
    const repo = makeTempDir("pump-sec-");
    await expect(getFileDiff(repo, "../../Windows/win.ini")).rejects.toThrow(
      /escapes project root/i,
    );

    expect(sanitizeExternalSessionId("sess-123_abc.0")).toBe("sess-123_abc.0");
    expect(sanitizeExternalSessionId("abc; calc.exe")).toBeNull();
    expect(sanitizeExternalSessionId("abc$(whoami)")).toBeNull();

    const blocked = await openSessionInOriginTool({
      id: "s1",
      projectId: "p1",
      folderId: null,
      provider: "claude",
      accountId: null,
      title: "Test",
      cwd: repo,
      externalSessionId: "evil; rm -rf /",
      source: "external_cli",
      originTool: "claude_code",
      originMetadataPath: null,
      starred: false,
      sortOrder: 0,
      status: "completed",
      lastEventSeq: 0,
      queuedPrompt: null,
      touchedFiles: [],
      createdAt: 0,
      updatedAt: 0,
    });
    expect(blocked.ok).toBe(false);
  });

  it("enforces WebSocket token/origin auth, Zod RPC validation, and EADDRINUSE port fallback", async () => {
    const home1 = makeTempDir("pump-d1-");
    const home2 = makeTempDir("pump-d2-");
    const d1 = await startPumpDaemon({
      port: 0,
      homeDir: home1,
      enableCollector: false,
    });
    let d2: Awaited<ReturnType<typeof startPumpDaemon>> | null = null;

    try {
      // Starting a second daemon on d1's already-occupied port should fall back cleanly
      d2 = await startPumpDaemon({
        port: d1.port,
        homeDir: home2,
        enableCollector: false,
      });
      expect(d2.port).not.toBe(d1.port);

      // 1. Unauthorized token rejected with 4001
      const badTokenCode = await new Promise<number>((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${d1.port}?token=wrong`);
        ws.on("close", (code) => resolve(code));
      });
      expect(badTokenCode).toBe(4001);

      // 2. Evil origin rejected with 4003
      const badOriginCode = await new Promise<number>((resolve) => {
        const ws = new WebSocket(
          `ws://127.0.0.1:${d1.port}?token=${d1.token}`,
          { headers: { origin: "https://evil.example.com" } },
        );
        ws.on("close", (code) => resolve(code));
      });
      expect(badOriginCode).toBe(4003);

      // 3. Valid token accepts RPC and validates malformed envelope
      const ws = new WebSocket(`ws://127.0.0.1:${d1.port}?token=${d1.token}`);
      await new Promise<void>((resolve) => ws.once("open", () => resolve()));

      const replies: Array<Record<string, unknown>> = [];
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
        if ("id" in msg) replies.push(msg);
      });

      ws.send(JSON.stringify({ id: "bad-1" })); // Missing method
      ws.send(JSON.stringify({ id: "ok-1", method: "daemon.status", params: {} }));

      const deadline = Date.now() + 2000;
      while (Date.now() < deadline && replies.length < 2) {
        await new Promise((r) => setTimeout(r, 25));
      }
      ws.close();

      const badReply = replies.find((r) => r.id === "bad-1");
      const okReply = replies.find((r) => r.id === "ok-1");
      expect(badReply?.ok).toBe(false);
      expect(okReply?.ok).toBe(true);
    } finally {
      await d1.close();
      if (d2) await d2.close();
    }
  }, 15000);
});
