# Super Mega Pump

A local-first AI coding workspace, unified conversation hub (Claude Code, Antigravity, Codex, Ollama), IDE-style tabbed editor, CLI (`smp`), and dual MCP server.

---

## Quick Install (`installer/`)

Super Mega Pump installs **directly as a full local Git workspace** so every source file remains accessible and easy to edit (or self-edit inside Super Mega Pump itself), while still giving you a native desktop launcher and shortcut.

All installation scripts and launcher sources live in the [`installer/`](./installer) folder.

### Windows (Recommended — Native `.exe` + Desktop Shortcut)

Run the Windows installer from inside a cloned repo (or double-click `installer/install-windows.bat`):

```powershell
powershell -ExecutionPolicy Bypass -File installer\install-windows.ps1
```

What the Windows installer does:
1. Installs dependencies (`pnpm install`) and builds all workspace packages (`pnpm build`) while keeping your full `.git` repository intact.
2. Compiles a windowless native Windows executable **`SuperMegaPump.exe`** (with the official Turbo Prism `P` icon) right inside your project directory — no terminal window pops up when you launch it.
3. Creates a **Super Mega Pump** shortcut on your Windows Desktop pointing directly to `<project-dir>\SuperMegaPump.exe`.

> **Tip:** To rebuild just `SuperMegaPump.exe` and refresh your Desktop shortcut without reinstalling dependencies:
> ```powershell
> powershell -ExecutionPolicy Bypass -File installer\install-windows.ps1 -SkipInstallDeps -SkipBuild
> ```

### macOS (Bash Installer)

> **Important macOS Note:** Because Super Mega Pump is an open-source local app and **not a signed/notarized Mac App Store bundle**, macOS Gatekeeper will block double-clicking unsigned scripts/apps by default. **Run both the installer and the launcher via `bash` in Terminal:**

```bash
bash installer/install-mac.sh
```

What the macOS installer does:
1. Installs dependencies (`pnpm install`) and builds all workspace packages (`pnpm build`) while keeping your full `.git` repository intact.
2. Creates an executable launcher **`SuperMegaPump.command`** in the project directory and links it on `~/Desktop/SuperMegaPump.command`.

To launch Super Mega Pump on macOS:

```bash
bash ./SuperMegaPump.command
# or from your Desktop:
bash ~/Desktop/SuperMegaPump.command
```

---

## Manual Development Workflow

If you prefer running from the command line directly:

```bash
pnpm install
pnpm build
pnpm dev
```

## Key Features

- **Unified Multi-Tool Workspace**: Syncs and manages conversations from **Claude Code**, **Antigravity**, **Codex**, and **Ollama** with real client conversation titles, live sync, and automatic divergence branching into **Side Chats**.
- **Project Overview**: Click any project in the sidebar to inspect conversation stats, AI notes rules, most frequently opened/edited files (user vs. AI), run command history, project creation date, and Git/GitHub commits, PRs, and contributor frequency.
- **IDE Tabbed Workspace & JetBrains-Style Dock Layout**: Preview vs. pinned tabs for chats, files, scratchpads, and project overviews, with stacked/scrolled tab layouts, size presets, active-project filtering, and drag-and-drop dockable Explorer, Changes & PR, AI Notes, Run, and Terminal panels.
- **CLI (`smp`) & MCP Server**: Plug-and-play CLI (`packages/cli`) and MCP server (`packages/mcp-server`) for headless automation and external UIs.

## Monorepo Layout

- `apps/desktop` — Electron desktop shell & direct local-FS fast-path
- `packages/ui` — React + Zustand + Tailwind renderer UI
- `packages/core` — Detached `pump-daemon`, SQLite store, multi-tool collector, provider adapters
- `packages/shared` — Shared protocol and domain types
- `packages/cli` — `smp` command-line interface
- `packages/mcp-server` — MCP JSON-RPC 2.0 server (stdio & HTTP)
- `installer/` — Windows & macOS installers + native Windows `.exe` launcher source
