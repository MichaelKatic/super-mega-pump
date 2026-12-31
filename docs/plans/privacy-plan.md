# Super Mega Pump (SMP) — Privacy, Encryption, Local-Only Mode, Transparency & EU Compliance Implementation Plan

---

## 1. Summary

This plan transforms Super Mega Pump (`super-mega-pump`, v0.1.2) from a plaintext, zero-server desktop hub into a **privacy-hardened, EU-compliant local-first workspace** while preserving its existing pnpm + Turbo + Electron + detached Node daemon architecture.

Codebase inspection surfaced several critical architectural facts that shape this plan:
1. **Electron main never loads SQLite directly**: [apps/desktop/src/main.ts](file:///C:/Stuff/Workspace/super-mega-pump/apps/desktop/src/main.ts) spawns `pump-daemon` ([packages/core/dist/daemon/cli.js](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/daemon/cli.ts)) as a detached plain Node.js process (`resolveDaemonNode`, preferring `<installDir>/.smp/node` Node 22 or system `node`) and speaks strictly over loopback HTTP/WS (`daemon.json`). Electron main *does* have `safeStorage`, while the detached daemon does not — requiring a secure startup key handoff (stdin pipe, never argv or env) and a clean unlock path for standalone `smp daemon start`.
2. **Neither `packages/cli` (except `smp daemon start`) nor `packages/mcp-server` opens `pump.db` directly**: all other CLI/MCP commands either run headless via `runAdapterTurn()` or talk to the running daemon over loopback HTTP/WS.
3. **Plaintext conversation leaks exist outside `pump.db`**: [packages/ui/src/store/uiCache.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/ui/src/store/uiCache.ts) (`smp-ui-cache-v1` in Chromium `localStorage`) persists up to 300 sessions, 25 source files, and the **last 80 `JournalEvent`s** in plaintext; [packages/ui/src/store/useChatDraftsStore.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/ui/src/store/useChatDraftsStore.ts) writes up to 200 unsent chat drafts to both `localStorage` and `~/.super-mega-pump/ui-prefs.json`; [packages/ui/src/store/useChatImageDraftsStore.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/ui/src/store/useChatImageDraftsStore.ts) writes pasted images to `IndexedDB`; [packages/core/src/tools/toolPolicyManager.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/tools/toolPolicyManager.ts) leaves `tmp/mcp-<sessionId>.json` (potentially containing MCP API keys) on disk after turns finish; and `PumpStore.deleteSession()` / `truncateEventsAfter()` in [packages/core/src/db/repositories.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/db/repositories.ts) currently **do not purge `session_fts`**.
4. **Multiple hidden background cloud calls bypass `SessionRunner`**:
   - [packages/core/src/sessions/sessionTitler.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/sessions/sessionTitler.ts) (`generateWithClaude`) silently spawns `claude --model haiku` with up to 14 KB of transcript on import / every 4 messages.
   - [packages/core/src/issues/githubIssues.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/issues/githubIssues.ts) (`summarizeIssueWithLocalModel`) — despite its name — actually invokes `claude --model haiku`.
   - [packages/core/src/projects/projectLogoScanner.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/projects/projectLogoScanner.ts) (`pickBestLogoWithAi`) spawns `claude --model haiku`.
   - [packages/core/src/audio/transcriptCleanup.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/audio/transcriptCleanup.ts) (`runCleanupModel`) defaults `task:audio_cleanup` to `claude:haiku`.
   - [packages/core/src/models/planUsage.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/models/planUsage.ts) (`fetchClaudeUsage`) hits `https://api.anthropic.com/api/oauth/usage` automatically on every auto-routed turn via `modelRouter.refreshQuickUsage()`.
   - [packages/core/src/projects/projectOverview.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/projects/projectOverview.ts) runs `gh pr list` on daemon startup (+3.5s) and every 5 minutes via `prewarmAllProjectOverviews()`.
   - [packages/core/src/providers/ollamaAdapter.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/providers/ollamaAdapter.ts) (`resolveOllamaHost`) honors `OLLAMA_HOST`, which could point to a remote non-loopback host unless validated under Local-only mode.

All seven workstreams are sequenced into **8 incremental phases** so each phase builds, passes `pnpm -r build && pnpm -r typecheck && pnpm -r test`, and ships independently verifiable security and compliance value.

---

## 2. Decisions Needed from the Owner

Every decision below blocks either architecture or legal compliance and should be confirmed before coding starts.

| # | Decision | Options | Recommendation & Why |
|---|---|---|---|
| **D1** | **Coupling DB encryption to usage-data sharing** *(OPEN DECISION from prompt)* | **(a)** Metrics-only telemetry, DB encryption **always ON** and fully independent of sharing.<br>**(b)** Metrics-only + a *separate*, always-unchecked opt-in for client-redacted conversation samples; DB encryption still **always ON**.<br>**(c)** Owner's original proposal: disable DB encryption when sharing is enabled. | **Strongly recommend (a).** Option (c) fails on two independent grounds: **(1) Technical**: leaving `pump.db` unencrypted on disk does *not* transmit anything to SMP — the daemon already decrypts `pump.db` in RAM while running, so disabling encryption adds zero data utility while exposing the user's chats, source excerpts, and `openai_api_key` in `settings` to local processes/backups. **(2) Legal**: under **GDPR Art. 7(4) & Recital 43**, consent is invalid if tied to a security/feature penalty ("freely given"), and intentionally turning off encryption at rest for consenting users conflicts with **GDPR Art. 25 (Privacy by Design)** and **Art. 32 (Security of Processing)** — plus severe developer-trust backlash. Only consider (b) later if a concrete routing/ML need arises and after a formal DPIA (GDPR Art. 35), because automated redaction never removes 100% of proprietary code, credentials, or PII. |
| **D2** | **Telemetry identifier model & GDPR Art. 27 EU Representative cost** | **(a)** Pseudonymous random `installId` (UUIDv4) + `deletionSecret` (enables retention/cohort metrics & per-install erasure) + appoint an **EU Art. 27 Representative** (and UK Art. 27 Rep) if owner is outside EU/UK.<br>**(b)** Truly **identifier-free** telemetry (no `installId`, no IP logging, coarse bucketed event pings only — still requires opt-in under ePrivacy Art. 5(3), but avoids storing personal/pseudonymous data server-side). | **Recommend (a) if owner budgets €250–€600/yr for an Art. 27 rep** (e.g., VeraSafe, EDPO, Prighter) and needs cohort/retention counts; **recommend (b) if SMP is an unfunded solo open-source project** and simple event counts (version/OS/feature/error rates) suffice. Under GDPR Art. 3(2) & Art. 27(2)(a), ongoing software telemetry is systematic (not "occasional"), so a non-EU controller storing per-install IDs *cannot* safely rely on the occasional-processing exemption. |
| **D3** | **Installer consent checkbox default by jurisdiction** | **(a)** Global opt-in (unchecked everywhere).<br>**(b)** Regional: unchecked (opt-in) for **EU-27 + EEA + UK + CH + BR + CA (at least QC) + KR + IN + CN + unknown/UTC**; pre-checked only for positively-identified remaining regions (e.g. US, AU, NZ).<br>**(c)** Strictly EU-only unchecked; pre-checked everywhere else. | **First choice: (a) global opt-in** (zero locale-detection edge cases, highest developer trust, compliant everywhere). **If keeping the owner's regional split, strictly choose (b)** — never (c). Treating EEA+UK+CH identically is essential (UK PECR/UK GDPR & Swiss revFADP mirror EU rules), and Brazil (LGPD), Quebec (Law 25), South Korea (PIPA), India (DPDP), and China (PIPL) all prohibit or severely restrict pre-ticked boxes for non-essential analytics. |
| **D4** | **Backend hosting provider & domain** | **(a)** **Hetzner Cloud (EU-owned, Germany `fsn1` or Finland `hel1`)** — ~$5–10/mo, free self-service GDPR DPA, no US-parent Chapter V transfer issues.<br>**(b)** **Scaleway (EU-owned, Paris `fr-par`)** — serverless containers + managed DB, GDPR DPA.<br>**(c)** **Cloudflare Workers + EU-jurisdiction D1/R2** — near-$0 cost, but US parent triggers EU-US DPF/SCC paperwork. | **Recommend (a) Hetzner Cloud (`fsn1`/`hel1`)** (or **(b) Scaleway** for managed serverless) behind a dedicated SMP domain (e.g., `telemetry.supermegapump.dev` + `privacy@supermegapump.dev`). EU-owned hosting eliminates Schrems II / third-country processor friction. Note: if the owner resides *outside* the EU and views raw `installId` records, remote access counts as a transfer — restrict non-EU admin dashboards to aggregated, non-personal rollups! |
| **D5** | **Controller identity & privacy contact** | Individual developer's legal name + postal address + dedicated email (`privacy@<domain>`) vs. LLC/company entity. | **Required before shipping telemetry.** GDPR Art. 13(1)(a) requires the controller's real identity and a private contact channel; a public GitHub Issues URL is **not** sufficient for private data-subject requests. |
| **D6** | **Local-only mode policy for Git push, `gh`, and embedded web tabs** | **(a) Strict offline**: block all cloud AI CLIs, background `gh`/usage/Whisper downloads, `smp-browser`, AND block `git push`, `gh` PR/issue RPCs, and `<webview>` web tabs.<br>**(b) AI-local-only**: block all AI/audio/image/telemetry/background cloud calls, while still permitting explicit user-initiated `git push` / `gh` / browser links (with a badge). | **Recommend (a) Strict offline by default** with an optional sub-toggle `"Allow manual Git/GitHub actions while Local-only is on"` (default OFF). That guarantees zero accidental egress (including the 5-minute background `gh pr list` poll and `IssueReporter` auto-fetch) while not locking out developers who just want local LLMs with git push. |
| **D7** | **`.smp-attachments/` lifecycle on disk** | **(a)** Keep encrypted canonical copies in `~/.super-mega-pump/attachments/`, materialize plaintext in `.smp-attachments/` during turns, and auto-delete plaintext after turn completion (re-materializing on resume if needed).<br>**(b)** Keep `.smp-attachments/` on disk during project lifetime, auto-exclude via `.git/info/exclude`, and delete on session delete / "Delete all my data". | **Recommend (b) for Phase 1, with an opt-in "Ephemeral attachments (wipe after turn)" toggle in Phase 2.** External CLIs (`claude`, `codex`, `agy`) read images from `.smp-attachments/` via their `Read` tool (`sessionRunner.ts:525`); deleting immediately can break resumed multi-turn references unless carefully re-materialized. Always add `.smp-attachments/` to `.git/info/exclude` immediately! |

---

## 3. Architecture

### 3.1 High-Level Component & Trust-Boundary Diagram

```mermaid
flowchart TD
    subgraph Desktop["Electron Desktop App (apps/desktop)"]
        UI["React UI (packages/ui)\nSettingsModal > Privacy\nSessionDataFlowDrawer"]
        Preload["Preload Bridge\napps/desktop/src/preload.ts"]
        Main["Electron Main Process\napps/desktop/src/main.ts"]
        SafeStore["Electron safeStorage\nDPAPI / Keychain / libsecret"]
        KeyMgr["KeyManager\napps/desktop/src/keyManager.ts"]
    end

    subgraph Disk["Local Storage (~/.super-mega-pump)"]
        KeyFile["db-key.enc (0600)\nSealed 256-bit DEK"]
        PrefsFile["privacy-prefs.json\nNon-secret policy + consent"]
        DB["pump.db (SQLCipher AES-256)\n+ session_fts + data_disclosures\n+ telemetry_queue + chat_drafts"]
        DaemonJson["daemon.json (0600)\nport + bearer token"]
    end

    subgraph Daemon["Detached Node.js Daemon (packages/core)"]
        Cli["daemon/cli.ts\nReads DEK from stdin once"]
        Server["daemon/server.ts\n127.0.0.1 HTTP + WS RPC"]
        Guard["privacy/localOnlyGuard.ts\nSingle Egress Gate"]
        TelMod["privacy/cliTelemetry.ts\nCLI env/flag scrubber"]
        Runner["daemon/sessionRunner.ts\n+ DisclosureRecorder"]
        Uploader["privacy/telemetryUploader.ts\nBatch + Kill Switch"]
    end

    subgraph External["External / Local Targets"]
        Ollama["Local Ollama\n127.0.0.1:11434 + Local Whisper"]
        CloudCLIs["Cloud CLIs & APIs\nClaude / Codex / Agy / OpenAI / GitHub"]
        Ingest["SMP EU Ingest API\nHetzner EU (Zero IP Log)"]
    end

    UI --> Preload --> Main
    Main --> KeyMgr --> SafeStore
    KeyMgr <--> KeyFile
    Main -- "1-shot stdin pipe (DEK)\nclosed immediately" --> Cli
    Main <--> |"ws://127.0.0.1 + token"| Server
    Cli --> DB
    Server <--> DB
    Server <--> PrefsFile
    Server --> DaemonJson
    Server --> Runner
    Runner --> Guard
    Guard --> TelMod
    TelMod --> Ollama
    Guard -. "Blocked when Local-Only ON" .-> CloudCLIs
    Server --> Uploader
    Uploader -. "Opt-in only + Blocked in Local-Only" .-> Ingest
```

### 3.2 Database Encryption & Key Lifecycle

#### Library Evaluation
| Criterion | `better-sqlite3-multiple-ciphers` (v13.x) | `@journeyapps/sqlcipher` | App-level column encryption (`node:crypto`) |
|---|---|---|---|
| API compatibility with `repositories.ts` (1,673 LOC) & `drizzle-orm/better-sqlite3` | **100% drop-in synchronous** | Breaks sync API & Drizzle adapter (full rewrite) | Partial; breaks SQL queries & `session_fts` FTS5 search |
| Prebuilt binaries (Win/Mac/Linux, Node 20–24, Electron 34+) | **Yes — Node-API (N-API) bundled prebuilds**, no `node-gyp` needed | Dropped Win prebuilds on modern Node; frequent ABI breaks | Pure JS/built-in |
| Opens existing plaintext DBs (Antigravity/Codex in `multiToolCollector.ts`) | **Yes** (just omit `PRAGMA key`) | Yes | N/A |
| Whole-DB protection (schema, FTS5, `settings.openai_api_key`, metadata) | **Yes (AES-256-CBC + HMAC-SHA512 per page via SQLCipher v4 mode)** | Yes | No (leaks schema, metadata, FTS index) |
| **Verdict** | **SELECTED** | Rejected | Use selectively only for non-SQLite blobs (attachments/draft images) |

- **Cipher parameters**: Configure `sqlite.pragma("cipher = 'sqlcipher'"); sqlite.pragma("legacy = 4");` and supply the 256-bit random DEK directly as a raw key via `sqlite.pragma(\`key = "raw:${dekHex}"\`);` (note: SQLite3MultipleCiphers uses `raw:<64-hex>` rather than SQLCipher's `x'...'`). Using a raw 256-bit key avoids PBKDF2 latency on every open while maintaining full 256-bit cryptographic entropy.
- **Native ABI & pnpm**: Because Electron main does **not** load SQLite (only Node.js daemon/CLI/tests do) AND `better-sqlite3-multiple-ciphers` v13+ uses **Node-API**, the same binary works across Node 20/22/24 (including private `.smp/node` Node 22) and Electron if ever packaged. Must add `better-sqlite3-multiple-ciphers: true` to [pnpm-workspace.yaml](file:///C:/Stuff/Workspace/super-mega-pump/pnpm-workspace.yaml) `allowBuilds`.

#### Key Generation, Storage, Handoff & Standalone CLI Access

```mermaid
sequenceDiagram
    participant Main as Electron Main (safeStorage)
    participant Disk as ~/.super-mega-pump/db-key.enc
    participant Daemon as Detached pump-daemon (Node)
    participant DB as pump.db (SQLCipher)

    Main->>Disk: Read db-key.enc (or generate 32B DEK & seal)
    Main->>Main: safeStorage.decryptString(ciphertext) -> dekHex
    Main->>Daemon: spawn(node, [cli.js, "--key-stdin"], stdio: ["pipe", logFd, logFd])
    Main->>Daemon: write("{dekHex, backend}\n") on stdin
    Main->>Daemon: stdin.end() & zero dekBuffer in Main RAM
    Daemon->>Daemon: Read 1 line from stdin (5s timeout)
    Daemon->>DB: Detect plaintext -> crash-safe migrate OR open with PRAGMA key
    Daemon->>Daemon: Zero raw dekBuffer after DB open; write daemon.json (0600)
    Daemon-->>Main: GET /health -> 200 OK (encryptionState: "encrypted")
```

- **Why stdin pipe (NOT env var or CLI arg)**:
  - CLI args are readable by any local user/process via `ps` / `Win32_Process.CommandLine` (SMP's own `externalServerDetector.ts` queries `Win32_Process`).
  - Env vars leak into `/proc/<pid>/environ` and are inherited by every child process spawned by the daemon (`claude`, `codex`, `agy`, `ProcessManager` dev servers).
  - A one-shot stdin pipe (`stdio: ["pipe", outFd, outFd]` in [apps/desktop/src/main.ts](file:///C:/Stuff/Workspace/super-mega-pump/apps/desktop/src/main.ts#L566-L588)) works cross-platform with `detached: true`, leaves zero trace in OS process tables, and fully detaches once `child.stdin.end()` + `child.unref()` completes.
- **How `packages/cli` and `packages/mcp-server` work with the encrypted DB**:
  - **Already-running daemon (`smp daemon status/stop`, `smp wait-chats`, `mcp-server --mode chats|browser`)**: communicate strictly over loopback HTTP/WS using `daemon.json` — **zero DB key access required**.
  - **Headless commands (`smp -p`, `smp run`, `smp image`, `mcp-server --mode client|images|tools`)**: do not open `pump.db`; read non-secret policy settings (`localOnly`, `cliTelemetry`) from `~/.super-mega-pump/privacy-prefs.json` (same pattern as `import-prefs.json`).
  - **Cold standalone `smp daemon start` (`packages/cli/src/bin.ts:154`) when Electron is NOT running**:
    1. If a healthy daemon already exists (`checkExistingDaemon`), reuse it.
    2. If `db-key.enc` uses `backend: "safeStorage"`, `smp daemon start` spawns a headless one-shot Electron helper (`electron <desktop-entry> --unseal-db-key`, exits in ~300 ms, writes DEK JSON to stdout pipe) so it uses the **exact same `safeStorage` sealed key** without maintaining a second native keychain library or divergent key copy.
    3. If Electron is unavailable (headless Linux/SSH) or `backend: "passphrase_scrypt"`, prompts for passphrase on TTY (or reads `--key-stdin` / `PUMP_DB_KEY_FILE` for automation).
    4. If `backend: "keyfile_fallback"`, reads `~/.super-mega-pump/db-key.fallback` (`0o600` / Windows user-only ACL).
- **Fallback hierarchy when `safeStorage` is unavailable** (e.g., Linux without `gnome-libsecret`/`kwallet`, where `safeStorage.isEncryptionAvailable()` is `false` or `safeStorage.getSelectedStorageBackend() === "basic_text"`):
  1. **Preferred**: Passphrase mode (`scrypt(N=131072, r=8, p=1)` KEK wrapping DEK with AES-256-GCM; unlocked once per daemon lifetime via modal/TTY).
  2. **Opt-in unattended fallback**: Local user-restricted keyfile (`~/.super-mega-pump/db-key.fallback`, POSIX `0o600`, Windows `icacls` current-user-only) — UI displays an explicit amber badge **"Reduced protection: no OS keychain detected"**. Never silently downgrade an encrypted DB to plaintext.

#### Crash-Safe Plaintext-to-Encrypted Migration (`packages/core/src/db/migration.ts`)
1. Inspect first 16 bytes of `pump.db`:
   - File absent → create fresh encrypted DB directly.
   - Header `!= "SQLite format 3\0"` → already encrypted; open with DEK and validate `SELECT count(*) FROM sqlite_master;`.
   - Header `== "SQLite format 3\0"` → plaintext DB requiring migration.
2. **Recovery pre-check** (handles crashes at any prior step):
   - If `pump.db.migrating.enc` exists alongside plaintext `pump.db` → delete incomplete `.migrating.enc` and retry.
   - If `pump.db` is missing and `pump.db.pre-encrypt.bak` exists → rename `.pre-encrypt.bak` → `pump.db` and retry.
   - If `pump.db` is valid encrypted and `pump.db.pre-encrypt.bak` or `pump.db.old` remains → verify `PRAGMA integrity_check` then unlink leftover plaintext backups.
3. **Atomic migration procedure** (before WS/HTTP server binds):
   - Open plaintext `pump.db` → `PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode = DELETE;` → close (merges and removes `-wal`/`-shm`).
   - Copy `pump.db` → `pump.db.pre-encrypt.bak` (`0o600`, `fsyncSync`).
   - Open plaintext `pump.db` → execute:
     ```sql
     ATTACH DATABASE '<pump.db.migrating.enc>' AS encrypted KEY 'raw:<dekHex>';
     PRAGMA encrypted.cipher = 'sqlcipher';
     PRAGMA encrypted.legacy = 4;
     SELECT sqlcipher_export('encrypted');
     DETACH DATABASE encrypted;
     ```
   - Close plaintext DB; open `pump.db.migrating.enc` with DEK → run `PRAGMA integrity_check;`, verify table row counts (`projects`, `sessions`, `session_events`, `settings`, `accounts`), rebuild/verify `session_fts` (`INSERT INTO session_fts(session_fts) VALUES('rebuild');` if needed), enable `PRAGMA journal_mode = WAL; PRAGMA wal_checkpoint(TRUNCATE);` → close.
   - Swap: rename `pump.db` → `pump.db.old`, rename `pump.db.migrating.enc` → `pump.db`, remove any stale `-wal`/`-shm`.
   - Re-open `pump.db` with DEK, verify `SELECT count(*) FROM sessions;`, then delete `pump.db.old` and `pump.db.pre-encrypt.bak` (zero-fill before unlink on best-effort basis, noting SSD wear-leveling limits in documentation).

#### Key Loss & Recovery Story
- **Recovery Key**: 256-bit DEK + 16-bit CRC checksum encoded as an 8-group Crockford Base32 string (e.g., `XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XX`).
- Users can view/copy/print it anytime in **Settings → Privacy → Database Encryption** (tracks `encryption.recovery_exported_at` to display a dismissible reminder if not yet backed up).
- **Unlock Failure Recovery Modal** (in Electron main/renderer): if `safeStorage` fails to unseal (OS reinstall, profile corruption, keychain reset, copied folder to a new machine) or the key fails to open `pump.db`, SMP halts cleanly and shows 3 actions:
  1. **Enter Recovery Key** → validates checksum, unlocks `pump.db`, re-seals into current `safeStorage`.
  2. **Exit without changes** (preserves encrypted file intact).
  3. **Reset Local Database** (double-confirm; moves unreadable DB to `pump.db.unreadable-<ts>` or deletes it, creates new key + DB; reminds user original external CLI chats can be re-imported).
- **Key Rotation**: Uses the same verified export-and-swap sequence (safer than in-place `PRAGMA rekey` under WAL mode), atomically replaces `db-key.enc`, and prompts the user to save the new recovery key.

#### Inventory & Treatment of All Other On-Disk Conversation Content
| Disk Location | Current Contents | Plan |
|---|---|---|
| `localStorage` `smp-ui-cache-v1` ([uiCache.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/ui/src/store/uiCache.ts)) | Plaintext cache of up to 300 sessions, 25 files (64 KB ea), **last 80 `JournalEvent`s** | **Strip sensitive payloads** (`activeSessionEvents`, `fileContentsByKey`, `queuedPrompt`, session titles) from `localStorage`; rely on loopback daemon WS (~10–20 ms load). Purge existing `smp-ui-cache-v1` on upgrade. |
| `~/.super-mega-pump/ui-prefs.json` + `localStorage` `smp-chat-drafts-v1` ([useChatDraftsStore.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/ui/src/store/useChatDraftsStore.ts)) | Up to 200 unsent chat message drafts in plaintext | **Migrate drafts into encrypted SQLite** (`chat_drafts` table + RPC `drafts.list`/`drafts.set`/`drafts.delete`); remove key from `ui-prefs.json` and `localStorage`. |
| Chromium `IndexedDB` `smp-chat-image-drafts` ([useChatImageDraftsStore.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/ui/src/store/useChatImageDraftsStore.ts)) | Unsent pasted images (base64 + thumbnails) | **Encrypt draft blobs via daemon RPC** (stored in `~/.super-mega-pump/attachments-enc/` with AES-256-GCM subkey derived from DEK via HKDF) and clear IndexedDB store. |
| `<session.cwd>/.smp-attachments/paste-*` ([sessionRunner.ts:231-265](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/daemon/sessionRunner.ts#L231-L265)) | Plaintext pasted PNG/JPG/WebP/GIF images read by CLIs | Auto-add `.smp-attachments/` to `<projectRoot>/.git/info/exclude`; store encrypted archive copy in `~/.super-mega-pump/attachments-enc/`; add opt-in "Wipe `.smp-attachments/` after turn" setting; include in session deletion & "Delete all my data". |
| `~/.super-mega-pump/tmp/mcp-<sessionId>.json` ([toolPolicyManager.ts:390-398](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/tools/toolPolicyManager.ts#L390-L398)) | Per-session MCP config (may hold custom MCP API keys); currently leaked on disk | **Unlink in `SessionRunner` `onExit` / `finally`** AND sweep `tmp/mcp-*.json` on daemon startup & shutdown. |
| `daemon.log`, `desktop-crash.log`, `launcher-*.log` | Operational logs (currently unbounded for `daemon.log` & macOS `launcher.log`) | **Keep unencrypted for crash debugging**, add redacting logger (never log prompts/keys/tokens), cap/rotate at 5 MB (max 3 files), include in "Delete all my data". |
| `<projectRoot>/AI_TOOLING.pump.md` ([aiNotesManager.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/notes/aiNotesManager.ts)) | Generated AI instructions (already in `.git/info/exclude`) | Must remain plaintext for CLIs to read; `ai_note_rules` DB table is encrypted; clearly disclose plaintext status in Privacy UI & Privacy Policy. |
| `~/.super-mega-pump/profiles/<provider>/<id>/` ([profileManager.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/accounts/profileManager.ts)) | Isolated CLI config/auth/history dirs | Owned by spawned CLIs (cannot encrypt in place); enforce `0o700`/user-only ACLs; optional deletion checkbox in "Delete all my data". |
| External CLI histories (`~/.claude/projects`, `~/.codex/sessions`, `~/.gemini/antigravity/brain`) | Original third-party transcripts imported into SMP | SMP's imported copy in `pump.db` is encrypted; **do not modify third-party dirs**; disclose clearly in Privacy UI & Policy. |

### 3.3 Local-Only Mode Egress Enforcement Matrix

Every single outbound egress path found in the codebase audit is gated by `LocalOnlyGuard` (`packages/core/src/privacy/localOnlyGuard.ts`):

| Egress Point | File & Function | Behavior When Local-Only Mode = ON |
|---|---|---|
| Claude / Codex / Antigravity turns | `claudeAdapter.ts`, `codexAdapter.ts`, `antigravityAdapter.ts`, `headless.ts` (`runAdapterTurn`) | **Hard-blocked** (`LOCAL_ONLY_BLOCKED` error before spawn) |
| Ollama turns / tags | `ollamaAdapter.ts` (`resolveOllamaHost`, `startTurn`) | **Allowed ONLY if host is loopback** (`127.0.0.1`, `localhost`, `[::1]`); remote `OLLAMA_HOST` blocked |
| Auto-routing & fallback chains | `modelRouter.ts` (`selectModelForPrompt`, `resolveWithFallback`), `sessionRunner.ts:328-437` | Filters strictly to `ollama` models; never falls back to `"claude"` or cloud groups |
| Auto-turn plan usage probe | `sessionRunner.ts:386` -> `modelRouter.refreshQuickUsage()` -> `planUsage.ts:157` (`fetchClaudeUsage`) | **Skipped** (returns cached/unavailable) |
| Manual plan usage / quota probes | `planUsage.ts` (`fetchClaudeUsage`, `fetchAgyUsage`), `agyPlan.ts` (`detectAgyPlan`) | **Blocked** |
| Background auto-titler | `sessionTitler.ts:53` (`generateWithClaude`) | **Blocked** (falls back to local truncation or local Ollama if configured) |
| Logo scanner AI picker | `projectLogoScanner.ts:272` (`pickBestLogoWithAi`) | **Blocked** (falls back to local heuristic scoring) |
| Issue Reporter AI summary & GitHub API | `githubIssues.ts:118-260` (`summarizeIssueWithLocalModel`, `listGitHubIssues`, `gh`) | **Blocked** |
| OpenAI Whisper dictation fallback | `audio/transcriber.ts:151-179` (`api.openai.com/v1/audio/transcriptions`) | **Blocked** (local `whisper.cpp` / system `whisper` only) |
| Whisper runtime/model auto-downloads | `audio/whisperRuntime.ts:96-154` (GitHub & Hugging Face) | **Blocked** (prompt user to pre-download or briefly turn off Local-only) |
| Dictation AI cleanup | `audio/transcriptCleanup.ts:257-298` (`runCleanupModel`) | **Blocked** for `claude`/`codex`; allows `ollama` or falls back to local `"smart"` cleanup |
| Image generation | `imagegen/backends.ts`, `imageGen.ts` (`spawnAgy`), `batch.ts` (`getImageQuota`) | **Blocks** `nano_banana`, `chatgpt`, and cloud `code` models; allows `code` only with `ollama` |
| Built-in & external MCP / Web tools | `toolPolicyManager.ts:334` (`buildClaudeToolArgs`), `browserBridge.ts` | Disables `native:web` (`WebSearch`/`WebFetch`), remote HTTP/SSE MCPs, `smp-browser`, cloud `smp-images` |
| Background GitHub PR polling | `server.ts:1632` (`prewarmAllProjectOverviews`) -> `projectOverview.ts:113` (`gh pr list`) | **Skipped** (local git stats only) |
| Git push / `gh` PR / CLI installers | `gitWorkflow.ts`, `gitService.ts`, `github/accounts.ts`, `cliInstaller.ts` | **Blocked** (with optional user sub-toggle for manual git/gh per Decision D6) |
| SMP anonymized usage telemetry | `privacy/telemetryUploader.ts` | **Paused / zero outbound traffic** |

### 3.4 Spawned CLI Telemetry Suppression Strategy

Centralized in `packages/core/src/privacy/cliTelemetry.ts` (`buildCliPrivacyEnv` + `buildCliPrivacyArgs`), applied across **all** CLI spawn sites (`AccountProfileManager.resolveEnv`, all 3 cloud adapters, `headless.ts`, `sessionTitler.ts`, `transcriptCleanup.ts`, `imageGen.ts`, `githubIssues.ts`, `projectLogoScanner.ts`, `planUsage.ts`, `agyPlan.ts`, and `ptyManager.ts` for provider login terminals):

| CLI (Installed Version) | Default Suppression Mechanism | Per-CLI Toggle | Honest Limitations (Disclosed in UI & Policy) |
|---|---|---|---|
| **Claude Code** (`2.1.322`) | Env vars: `DISABLE_TELEMETRY=1`, `DISABLE_ERROR_REPORTING=1`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, `DO_NOT_TRACK=1` | `cliTelemetry.claude` (default `true` = suppressed) | Does **not** change Anthropic account-level model-training opt-out (`claude.ai`/Console settings) or API abuse/safety logs. |
| **OpenAI Codex** (`0.179.0`) | Per-invocation CLI flags before `exec`: `-c analytics.enabled=false -c otel.log_user_prompt=false` + env `DO_NOT_TRACK=1` (avoids mutating user's `~/.codex/config.toml`; leaves explicit user-configured custom OTel collectors intact unless user disables them) | `cliTelemetry.codex` (default `true` = suppressed) | Enterprise/MDM managed Codex policies override `-c`; OpenAI server-side training/retention preferences live in the user's ChatGPT/OpenAI account; CLI config keys could change across versions (guarded by version/fallback check). |
| **Google Antigravity (`agy`)** | CLI flag in `buildAgyArgs` & `spawnAgy`: `--settings '{"enableTelemetry":false}'` + env `DO_NOT_TRACK=1` | `cliTelemetry.agy` (default `true` = suppressed) | **Cannot fully disable account-level telemetry via CLI flags alone.** For Google Account / Workspace sign-ins, `agy` persists telemetry & training settings on the Google account profile (and shared CLI server). UI explicitly instructs users to verify via `agy` → `/config` (or Workspace Admin Console). |
| **Ollama** (`0.40.26`) | None required (no built-in telemetry) | Read-only info badge | Loopback-only host verified when Local-only mode is ON. |

*(Note on `ProcessManager`: `packages/core/src/processes/processManager.ts` spawns user project dev servers like Vite/Next/pytest, not AI CLIs, so SMP does **not** pollute user dev server environments with AI CLI variables.)*

---

## 4. Work Breakdown by Phase

> **Build reminder across all phases**: The detached daemon runs from built `dist/`, so any change to `packages/shared` or `packages/core` requires `pnpm -r build` (and daemon restart) before manual verification.

---

### Phase 1 — Shared Privacy Types, Policy Store & Database Encryption Foundation

**Goal**: Replace `better-sqlite3` with `better-sqlite3-multiple-ciphers`, implement `safeStorage` key sealing/unsealing + stdin handoff to detached daemon, implement crash-safe plaintext-to-SQLCipher migration, recovery key export/unlock, and close plaintext leaks in `uiCache`, `chat_drafts`, `tmp/mcp-*.json`, and `session_fts` deletion.

**Files to change / create**:
- `[MODIFY]` [pnpm-workspace.yaml](file:///C:/Stuff/Workspace/super-mega-pump/pnpm-workspace.yaml) — add `better-sqlite3-multiple-ciphers: true` to `allowBuilds`.
- `[MODIFY]` [packages/core/package.json](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/package.json) — swap `better-sqlite3` for `better-sqlite3-multiple-ciphers` (v13.x N-API).
- `[NEW]` `packages/core/src/privacy/privacyPrefs.ts` — reads/writes non-secret `~/.super-mega-pump/privacy-prefs.json` (versioned schema: `localOnly`, `allowManualGitInLocalOnly`, `cliTelemetry`, `telemetryConsent`, `regionDetected`, `consentVersion`, `consentTimestamp`, `ephemeralAttachments`). Mirrors `importPrefs.ts` pattern.
- `[NEW]` `packages/core/src/db/keyEnvelope.ts` — `db-key.enc` envelope types, 256-bit DEK generation, Crockford Base32 recovery key encoder/decoder with CRC-16 checksum, `scrypt` passphrase KEK wrapper, HKDF subkey derivation (for encrypted draft attachments), and `keyfile_fallback` (`0o600` + Windows `icacls` user-only ACL helper).
- `[NEW]` `packages/core/src/db/migration.ts` — `detectDbEncryptionState()`, `migratePlaintextToEncrypted()` (WAL checkpoint → `.pre-encrypt.bak` → `ATTACH ... KEY 'raw:...'` + `sqlcipher_export` → `PRAGMA integrity_check` + row-count + `session_fts` verification → atomic swap → backup cleanup), `rotateDatabaseKey()`, and crash-recovery logic.
- `[MODIFY]` [packages/core/src/db/database.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/db/database.ts) — switch import to `better-sqlite3-multiple-ciphers`, extend `openPumpDatabase(dbPath, options?: { encryptionKeyHex?: string; cipher?: "sqlcipher" })`, apply `PRAGMA cipher = 'sqlcipher'`, `PRAGMA legacy = 4`, `PRAGMA key = "raw:<hex>"` before any query; add `chat_drafts` table.
- `[MODIFY]` [packages/core/src/db/schema.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/db/schema.ts) — add Drizzle table definitions for `chat_drafts` (and align missing tables).
- `[MODIFY]` [packages/core/src/db/repositories.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/db/repositories.ts) — fix `deleteSession()` (L624–640) and `truncateEventsAfter()` (L1653–1672) to delete corresponding rows from `session_fts`; add `listChatDrafts`, `setChatDraft`, `deleteChatDraft`, `exportAllUserData()`, `wipeAllDatabaseData()`.
- `[MODIFY]` [packages/core/src/collector/multiToolCollector.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/collector/multiToolCollector.ts) — switch `import Database from "better-sqlite3"` (L294, L346) to `better-sqlite3-multiple-ciphers` (opening external plaintext DBs without `PRAGMA key`).
- `[MODIFY]` [packages/core/src/db/paths.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/db/paths.ts) — add `dbKeyPath` (`db-key.enc`), `privacyPrefsPath` (`privacy-prefs.json`), `attachmentsEncDir` (`attachments-enc`).
- `[MODIFY]` [packages/core/src/daemon/cli.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/daemon/cli.ts) — parse `--key-stdin`, read 1-line JSON key payload from `process.stdin` (5s timeout), run migration if needed, zero buffer after DB open.
- `[MODIFY]` [packages/core/src/daemon/server.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/daemon/server.ts) — pass `encryptionKeyHex` into `startPumpDaemon()`, expose `encryptionStatus` in `GET /health` & `daemon.status`, sweep stale `tmp/mcp-*.json` on boot/close, add `drafts.*` and `privacy.getEncryptionStatus` / `privacy.exportRecoveryKey` / `privacy.rotateKey` RPCs.
- `[MODIFY]` [packages/core/src/daemon/sessionRunner.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/daemon/sessionRunner.ts) — unlink `tmp/mcp-<sessionId>.json` in `onExit` / `finally`; add `.smp-attachments/` to `<projectRoot>/.git/info/exclude` inside `saveImagesToWorkspace()`.
- `[NEW]` `apps/desktop/src/keyManager.ts` — Electron `safeStorage` integration (`ensureDbKey`, `unsealDbKey`, `sealDbKey`, `importRecoveryKey`, `detectKeychainBackend`), plus `--unseal-db-key` headless CLI helper mode for standalone `smp daemon start`.
- `[MODIFY]` [apps/desktop/src/main.ts](file:///C:/Stuff/Workspace/super-mega-pump/apps/desktop/src/main.ts) — import `safeStorage`, update `ensureDetachedDaemon()` (L499–610) to pipe DEK over `stdin` (`stdio: ["pipe", outFd, outFd]`) and close immediately; handle unlock failure via recovery modal IPC; add log rotation for `daemon.log`; scrub `smp-chat-drafts-v1` from `ui-prefs.json` on migration; update `getRelaunchStatus()` watched files if needed.
- `[MODIFY]` [apps/desktop/src/preload.ts](file:///C:/Stuff/Workspace/super-mega-pump/apps/desktop/src/preload.ts) — add IPC channels for unlock recovery dialog and native file save dialog (`pump:saveExportFile`).
- `[MODIFY]` [packages/cli/src/bin.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/cli/src/bin.ts) — update `smp daemon start` (L154) to resolve DEK (via headless Electron `--unseal-db-key` helper, passphrase prompt, or fallback keyfile) before calling `startPumpDaemon()`.
- `[MODIFY]` [packages/ui/src/store/uiCache.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/ui/src/store/uiCache.ts) — stop persisting `activeSessionEvents`, `fileContentsByKey`, `queuedPrompt`, and chat titles in plaintext `localStorage`; purge legacy `smp-ui-cache-v1`.
- `[MODIFY]` [packages/ui/src/store/useChatDraftsStore.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/ui/src/store/useChatDraftsStore.ts) & [packages/ui/src/store/useChatImageDraftsStore.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/ui/src/store/useChatImageDraftsStore.ts) — back drafts by encrypted daemon RPCs (`drafts.*`) instead of plaintext `localStorage` / `ui-prefs.json` / `IndexedDB`.
- `[MODIFY]` [packages/shared/src/types.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/shared/src/types.ts) & [packages/shared/src/protocol.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/shared/src/protocol.ts) — add `EncryptionStatus`, `PrivacySettings`, `ChatDraft`, and new RPC method signatures.

**Schema / Protocol Changes**:
- New SQLite table: `chat_drafts(session_id TEXT PRIMARY KEY, text TEXT NOT NULL, images_json TEXT NOT NULL DEFAULT '[]', updated_at INTEGER NOT NULL)`.
- New RPCs: `drafts.list`, `drafts.set`, `drafts.delete`, `privacy.getEncryptionStatus`, `privacy.getRecoveryKey`, `privacy.rotateKey`.
- `DaemonStatus` gains `encryption: { encrypted: boolean; cipher: "sqlcipher" | "none"; backend: KeyBackend; recoveryExportedAt: number | null }`.

**Tests** (`packages/core/src/__tests__/encryption.test.ts`):
- Fresh encrypted DB creation (verify raw file bytes do NOT contain `"SQLite format 3"` or test message plaintext).
- Opening encrypted DB with wrong key fails cleanly; opening with right key succeeds.
- Plaintext → encrypted migration preserving all 19 tables + `session_fts` FTS5 search queries + `PRAGMA integrity_check === "ok"`.
- Simulated crash recovery (stale `.migrating.enc`, missing `pump.db` with `.pre-encrypt.bak`, leftover `.pre-encrypt.bak` after swap).
- Key rotation round-trip + recovery key Crockford Base32 encode/decode + invalid checksum rejection.
- `deleteSession` and `truncateEventsAfter` leave zero matching rows in `session_fts`.
- External plaintext DB reading (simulated Antigravity/Codex DB) still works without `PRAGMA key`.
- `stdin` key handoff test spawning daemon child process.

**Risks**:
- `better-sqlite3-multiple-ciphers` prebuild resolution on Windows private Node 22 + pnpm hoisted layout (`pnpm-workspace.yaml` `allowBuilds` must match exact package name).
- Windows file locking during rename swap in `migratePlaintextToEncrypted()` (mitigated by explicit `db.close()`, WAL checkpoint to DELETE mode, retry loop with 100 ms backoff, and `.pre-encrypt.bak` recovery).
- FTS5 shadow tables inside `sqlcipher_export` (mitigated by explicit post-migration FTS5 query check + `rebuild` fallback).

---

### Phase 2 — Local-Only Mode (Core Enforcement + UI Indicators)

**Goal**: Enforce Local-only mode across every single egress point in `@pump/core`, `@pump/cli`, `@pump/mcp-server`, and reflect clear blocking/recovery states across `@pump/ui`.

**Files to change / create**:
- `[NEW]` `packages/core/src/privacy/localOnlyGuard.ts` — `LocalOnlyBlockedError` (`code = "LOCAL_ONLY_BLOCKED"`), `isLoopbackHost(url)`, `assertCloudAllowed(prefs, feature)`, `assertProviderAllowed(prefs, provider, env)`.
- `[MODIFY]` [packages/core/src/providers/claudeAdapter.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/providers/claudeAdapter.ts), [codexAdapter.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/providers/codexAdapter.ts), [antigravityAdapter.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/providers/antigravityAdapter.ts), [ollamaAdapter.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/providers/ollamaAdapter.ts), [headless.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/providers/headless.ts) — enforce `assertProviderAllowed()` before spawning or calling `fetch`; validate `resolveOllamaHost(env)` is loopback in `OllamaAdapter`.
- `[MODIFY]` [packages/core/src/models/modelRouter.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/models/modelRouter.ts) — make `selectModelForPrompt()`, `resolveWithFallback()`, and `refreshQuickUsage()` respect `localOnly` (restrict auto-routing & fallbacks strictly to `ollama`).
- `[MODIFY]` [packages/core/src/daemon/sessionRunner.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/daemon/sessionRunner.ts) — skip `refreshQuickUsage()` (L386), block explicit cloud overrides and `detectModelInPrompt` cloud picks with `LOCAL_ONLY_BLOCKED`, remove `"claude"` default fallback (L403–413) when `localOnly` is ON.
- `[MODIFY]` [packages/core/src/tools/toolPolicyManager.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/tools/toolPolicyManager.ts) & [packages/core/src/daemon/browserBridge.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/daemon/browserBridge.ts) — strip `native:web`, remote-URL MCP servers, `smp-browser`, and cloud `smp-images` when `localOnly` is ON.
- `[MODIFY]` Out-of-band egress callers:
  - [packages/core/src/sessions/sessionTitler.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/sessions/sessionTitler.ts) — skip `generateWithClaude()` when `localOnly` is ON (use deterministic local title or local Ollama).
  - [packages/core/src/projects/projectLogoScanner.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/projects/projectLogoScanner.ts) — skip `pickBestLogoWithAi()`.
  - [packages/core/src/issues/githubIssues.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/issues/githubIssues.ts) — block `summarizeIssueWithLocalModel()`, `gh`, and GitHub REST fallback.
  - [packages/core/src/audio/transcriber.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/audio/transcriber.ts), [whisperRuntime.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/audio/whisperRuntime.ts), [transcriptCleanup.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/audio/transcriptCleanup.ts) — block OpenAI Whisper, auto-downloads, and cloud cleanup models (`claude`/`codex`), falling back to local `"smart"` cleanup.
  - [packages/core/src/imagegen/backends.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/imagegen/backends.ts), [imageGen.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/imagegen/imageGen.ts), [batch.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/imagegen/batch.ts) — block `nano_banana`, `chatgpt`, `getImageQuota`, and non-Ollama `code` image generation.
  - [packages/core/src/models/planUsage.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/models/planUsage.ts), [agyPlan.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/models/agyPlan.ts), [providers/cliInstaller.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/providers/cliInstaller.ts).
  - [packages/core/src/daemon/server.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/daemon/server.ts) & [projects/projectOverview.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/projects/projectOverview.ts) — skip `prewarmAllProjectOverviews()` `gh pr list` polling; gate `git.publish`, `git.createPr`, `git.createBranchPr`, `git.mergePr`, `github.*`, `issues.*` (respecting optional `allowManualGitInLocalOnly`).
- `[MODIFY]` UI components:
  - [packages/ui/src/store/usePumpStore.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/ui/src/store/usePumpStore.ts) — hydrate `privacySettings` on connect, listen for `privacy.updated` broadcasts.
  - [packages/ui/src/components/TopToolbar.tsx](file:///C:/Stuff/Workspace/super-mega-pump/packages/ui/src/components/TopToolbar.tsx) — render persistent `"Local Only"` pill (clickable to open `Settings → Privacy`).
  - [packages/ui/src/components/SessionCanvas.tsx](file:///C:/Stuff/Workspace/super-mega-pump/packages/ui/src/components/SessionCanvas.tsx) — lock cloud models in `ComposerModelOverridePicker`, show blocking warning banner above composer with 1-click **[Switch to Ollama]** and **[Privacy Settings]**, default new chats to `"ollama"` when `localOnly` is ON.
  - [packages/ui/src/components/Sidebar.tsx](file:///C:/Stuff/Workspace/super-mega-pump/packages/ui/src/components/Sidebar.tsx) (L369, L384) & [WorkspaceTabs.tsx](file:///C:/Stuff/Workspace/super-mega-pump/packages/ui/src/components/WorkspaceTabs.tsx) (L324) — replace hardcoded `"claude"` with `localOnly ? "ollama" : "claude"`.
  - [packages/ui/src/components/ModelRoutingModal.tsx](file:///C:/Stuff/Workspace/super-mega-pump/packages/ui/src/components/ModelRoutingModal.tsx), [PlanUsageSection.tsx](file:///C:/Stuff/Workspace/super-mega-pump/packages/ui/src/components/PlanUsageSection.tsx), [VoiceDictationSection.tsx](file:///C:/Stuff/Workspace/super-mega-pump/packages/ui/src/components/VoiceDictationSection.tsx), [ImageGenSection.tsx](file:///C:/Stuff/Workspace/super-mega-pump/packages/ui/src/components/ImageGenSection.tsx), [IssueReporter.tsx](file:///C:/Stuff/Workspace/super-mega-pump/packages/ui/src/components/IssueReporter.tsx) — disable cloud controls with clear Local-only notice; suppress auto `refreshPlanUsage()` and auto `issues.list` on connect.

**Schema / Protocol Changes**:
- RPCs: `privacy.getSettings`, `privacy.setSettings`.
- Broadcast: `{ event: "privacy.updated"; data: PrivacySettings }`.
- RPC error code: `"LOCAL_ONLY_BLOCKED"`.

**Tests** (`packages/core/src/__tests__/localOnly.test.ts`):
- Unit tests verifying every cloud adapter, `runAdapterTurn`, `SessionRunner.sendPrompt` (explicit override, prompt mention `"use Opus"`, auto-routing fallback), `OllamaAdapter` with remote `OLLAMA_HOST=http://10.0.0.5:11434`, `transcribeAudioBuffer` OpenAI fallback, `transcriptCleanup` Claude/Codex, `SessionTitler`, `pickBestLogoWithAi`, `githubIssues`, `planUsage`, `imagegen`, and `ToolPolicyManager` all throw `LOCAL_ONLY_BLOCKED` or stay strictly local when `localOnly === true`.
- Verify local `OllamaAdapter` (`127.0.0.1:11434`) and local `whisper-cli` succeed while `localOnly === true`.

**Risks**:
- Users who turn on Local-only mode without Ollama installed may hit a dead end → mitigate with a clear inline status card inside the composer banner and Privacy panel showing Ollama installation status (and noting that downloading Ollama requires temporarily turning Local-only off or installing it separately).
- Missing a newly added background `fetch`/`execFile` call → add a static lint/test check grepping `packages/core/src` for `fetch(` / `https://` outside allowlisted guarded modules.

---

### Phase 3 — Per-Conversation Data-Flow Transparency

**Goal**: Record every outbound data disclosure per conversation (provider, model, locality, data kinds, approx bytes, timestamps) and display a clean, non-intrusive per-session transparency indicator and timeline drawer.

**Files to change / create**:
- `[MODIFY]` [packages/core/src/db/database.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/db/database.ts) & [schema.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/db/schema.ts) — add `data_disclosures` table and indexes (`idx_data_disclosures_session_created`, `idx_data_disclosures_session_provider`).
- `[MODIFY]` [packages/core/src/db/repositories.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/db/repositories.ts) — add `recordDataDisclosure()`, `listSessionDisclosures(sessionId, opts)`, `summarizeSessionDisclosures(sessionId)`.
- `[NEW]` `packages/core/src/privacy/disclosureRecorder.ts` — helper classifying tool calls (`Read`/`View`/`Glob`/`Grep` → `file_content`, `.smp-attachments` → `image_attachment`, `mcp__*` → `mcp_call`, `WebFetch`/`WebSearch` → `web`), mapping providers to human-readable destination labels (`Anthropic (Claude Code)`, `OpenAI (Codex)`, `Google (Antigravity)`, `Local Ollama (127.0.0.1)`), calculating approx byte sizes without storing raw prompt/file content.
- `[MODIFY]` [packages/core/src/daemon/sessionRunner.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/daemon/sessionRunner.ts) — hook `DisclosureRecorder` at:
  - Pre-turn (`L547`): `prompt_text`, `prior_context` (when `!resumeId`), `image_attachment`.
  - `onEvent` `tool_call` (`L681`) & `tool_result` (`L706`): correlate `toolId → toolName` to record `file_content`, `mcp_call`, and `tool_output` byte sizes sent back to the provider.
  - `respondInput` (`L922`): `user_reply`.
  - `usage` (`L610`) / `session_completed` (`L723`): attach token metadata (and fix `tokensUsed: 0` in `recordUsage`!).
- `[MODIFY]` [packages/core/src/sessions/sessionTitler.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/sessions/sessionTitler.ts) & [packages/core/src/audio/dictation.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/audio/dictation.ts) — record `title_excerpt` (Claude Haiku) and `audio` / cleanup disclosures linked to `sessionId` when invoked.
- `[MODIFY]` [packages/core/src/daemon/server.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/daemon/server.ts), [packages/shared/src/types.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/shared/src/types.ts), [packages/shared/src/protocol.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/shared/src/protocol.ts) — add `sessions.getDisclosures` RPC and `disclosure.recorded` broadcast.
- `[NEW]` `packages/ui/src/components/SessionDataFlowDrawer.tsx` — slide-over drawer / popover displaying per-provider summary pills, data-kind totals, filterable chronological disclosure log, and explicit transparency note about CLI-internal workspace reads (e.g. `CLAUDE.md`).
- `[MODIFY]` [packages/ui/src/components/SessionCanvas.tsx](file:///C:/Stuff/Workspace/super-mega-pump/packages/ui/src/components/SessionCanvas.tsx) — place clickable Data-Flow pill in the currently empty right side of `<header>` (L3206–3296).

**Schema / Protocol Changes**:
- New SQLite table `data_disclosures` (`id`, `session_id` FK `ON DELETE CASCADE`, `event_seq`, `turn_id`, `provider`, `model`, `endpoint_kind`, `destination_label`, `data_kind`, `summary`, `item_count`, `approx_bytes`, `metadata_json`, `created_at`).
- RPC: `sessions.getDisclosures` (`{ sessionId, limit?, beforeId? }` → `{ summary: SessionDisclosureSummary, entries: DataDisclosureRecord[] }`).
- Broadcast: `{ event: "disclosure.recorded"; data: DataDisclosureRecord }`.

**Tests** (`packages/core/src/__tests__/disclosures.test.ts`):
- Simulated multi-tool turn (prompt + pasted image + `Read` tool call/result + `mcp__smp-browser__read` + `WebFetch` + `respondInput`) asserts exact `data_disclosures` rows, byte counts, and `SessionDisclosureSummary` rollups.
- Deleting a session cascades and deletes all its `data_disclosures` rows.
- `SessionTitler` auto-title invocation logs a `title_excerpt` disclosure for that session.

**Risks**:
- High tool-call volume (e.g., 200 `tool_result` events in a long coding session) could bloat the drawer → paginate `sessions.getDisclosures` (default `limit: 100`) and group repeated same-turn tool outputs in UI with expandable details.
- Over-promising visibility into CLI internals → include clear UI copy noting that external CLIs may read repo instruction files directly without emitting tool events.

---

### Phase 4 — Spawned CLI Telemetry Suppression

**Goal**: Disable telemetry/error-reporting in Claude Code, OpenAI Codex, and Google Antigravity by default on every spawn, with per-CLI toggles and transparent limitation disclosures.

**Files to change / create**:
- `[NEW]` `packages/core/src/privacy/cliTelemetry.ts` — `buildCliPrivacyEnv(provider, prefs)` and `buildCliPrivacyArgs(provider, prefs)`:
  - `claude`: `{ DISABLE_TELEMETRY: "1", DISABLE_ERROR_REPORTING: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DO_NOT_TRACK: "1" }`.
  - `codex`: args `["-c", "analytics.enabled=false", "-c", "otel.log_user_prompt=false"]`, env `{ DO_NOT_TRACK: "1" }`.
  - `agy`: args `["--settings", JSON.stringify({ enableTelemetry: false })]`, env `{ DO_NOT_TRACK: "1" }`.
  - `ollama`: no-op.
- `[MODIFY]` [packages/core/src/accounts/profileManager.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/accounts/profileManager.ts) — merge `buildCliPrivacyEnv(provider, prefs)` inside `AccountProfileManager.resolveEnv()` (L45–68) while preserving explicit user env overrides if toggle is OFF.
- `[MODIFY]` [packages/core/src/providers/codexAdapter.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/providers/codexAdapter.ts) — prepend `buildCliPrivacyArgs("codex", prefs)` in `startTurn()` (L367) before `"exec"`, and merge privacy env in `detectCli`/`checkAuth`.
- `[MODIFY]` [packages/core/src/providers/antigravityAdapter.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/providers/antigravityAdapter.ts) — append `buildCliPrivacyArgs("agy", prefs)` in `buildAgyArgs()` (L332–340).
- `[MODIFY]` [packages/core/src/providers/claudeAdapter.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/providers/claudeAdapter.ts) & [headless.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/providers/headless.ts) — ensure `buildCliPrivacyEnv` is applied even when `account === null` or invoked headlessly from `smp` / `mcp-server`.
- `[MODIFY]` Direct out-of-band CLI spawners: [sessions/sessionTitler.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/sessions/sessionTitler.ts), [audio/transcriptCleanup.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/audio/transcriptCleanup.ts), [imagegen/imageGen.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/imagegen/imageGen.ts), [issues/githubIssues.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/issues/githubIssues.ts), [projects/projectLogoScanner.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/projects/projectLogoScanner.ts), [models/planUsage.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/models/planUsage.ts), [models/agyPlan.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/models/agyPlan.ts).

**Schema / Protocol Changes**:
- `PrivacySettings.cliTelemetry: { claude: boolean; codex: boolean; agy: boolean }` (all default `true`).

**Tests** (`packages/core/src/__tests__/cliTelemetry.test.ts`):
- Verify `buildCliPrivacyEnv` & `buildCliPrivacyArgs` output for each provider when ON vs OFF.
- Verify `AccountProfileManager.resolveEnv`, `buildAgyArgs`, and `CodexAdapter` arg construction include exact expected flags/env vars by default and omit them when the user toggles a specific CLI off.
- Smoke test in `models.live.test.ts` verifying `codex -c analytics.enabled=false -c otel.log_user_prompt=false --version` and `agy --settings '{"enableTelemetry":false}' --help` don't reject flags on installed CLI versions (`codex-cli 0.179.0`, current `agy`).

**Risks**:
- Upstream CLI flag/key renames (e.g., Codex changing `analytics.enabled` or rejecting unknown `-c` keys in future releases) → parse stderr for unknown config key errors and retry once without the unrecognized `-c` pair while logging a warning in the Privacy panel.
- `agy` shared server mode ignores `--settings` for telemetry on Google Account logins → documented transparently in Privacy UI with `/config` guidance.

---

### Phase 5 — Settings → Privacy Panel, Data Export & Delete All My Data

**Goal**: Build the new `"Privacy"` section in `SettingsModal.tsx` matching existing Display/Import card design, hosting all privacy controls plus GDPR Art. 15/17/20 Export and Delete All Data workflows.

**Files to change / create**:
- `[MODIFY]` [packages/ui/src/store/useThemeStore.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/ui/src/store/useThemeStore.ts) — add `"privacy"` to `SettingsCategoryId` (L24–31).
- `[MODIFY]` [packages/ui/src/components/SettingsModal.tsx](file:///C:/Stuff/Workspace/super-mega-pump/packages/ui/src/components/SettingsModal.tsx) — add `{ id: "privacy", label: "Privacy", icon: <Shield className="h-4 w-4" /> }` to `CATEGORIES` (L148–163), add subtitle copy, render `<PrivacySettingsPanel />`.
- `[NEW]` `packages/ui/src/components/PrivacySettingsPanel.tsx` — card-based panel matching `ImportSettingsPanel.tsx` and `Display` styling:
  1. **Local-Only Mode** card (master toggle + optional manual Git/GitHub sub-toggle + expandable blocked-services list).
  2. **Database Encryption** card (cipher/backend badge, recovery key modal, rotate key action, plaintext disk items disclosure).
  3. **CLI Telemetry Controls** card (per-CLI toggles for Claude Code, Codex, Antigravity with honest caveats + Ollama info badge).
  4. **Anonymized Usage Data Sharing** card (toggle, region/consent audit info, random `installId` + **[Reset Install ID]**, **[Inspect Exact Payload]** viewer).
  5. **Your Data** card (**[Export My Data]** → JSON/ZIP via native Save dialog; **[Delete All My Data]** → confirmation modal with granular checkboxes for DB, caches/logs/drafts, `.smp-attachments/`, CLI profiles, and server-side `DELETE /v1/install/:id`).
  6. **Privacy Policy & Providers** card (clickable links to SMP Privacy Policy + Anthropic/OpenAI/Google policies).
- `[NEW]` `packages/ui/src/components/DatabaseUnlockModal.tsx` — recovery key entry / reset flow shown if `db-key.enc` unsealing fails at startup.
- `[NEW]` `packages/core/src/privacy/dataRights.ts` — `exportUserDataArchive()` (exports all DB tables + `privacy-prefs.json` + `import-prefs.json` + pending telemetry queue into structured JSON, redacting nothing that belongs to the user) and `deleteAllUserData(options)` (closes/wipes `pump.db`, `-wal`, `-shm`, `session_fts`, `attachments-enc/`, `tmp/`, `project-logos/`, logs, optional `.smp-attachments/` across known project roots, optional `profiles/`, triggers backend deletion if enabled, and signals Electron main to clear Chromium `localStorage`, `IndexedDB`, and `ui-prefs.json`).
- `[MODIFY]` [packages/core/src/daemon/server.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/daemon/server.ts), [apps/desktop/src/main.ts](file:///C:/Stuff/Workspace/super-mega-pump/apps/desktop/src/main.ts), [packages/shared/src/protocol.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/shared/src/protocol.ts) — wire `privacy.exportData`, `privacy.deleteAllData`, and Electron `pump:clearRendererStorage` (`session.defaultSession.clearStorageData()`).

**Schema / Protocol Changes**:
- RPCs: `privacy.exportData` (`{ targetPath?: string }` → `{ path, bytes, counts }`), `privacy.deleteAllData` (`{ includeAttachments: boolean; includeProfiles: boolean; requestServerDeletion: boolean }` → `{ deletedPaths, serverDeletionStatus }`).

**Tests** (`packages/core/src/__tests__/dataRights.test.ts`, `packages/ui/src/__tests__/privacyPrefs.test.ts`):
- Export produces valid JSON containing projects, sessions, events, disclosures, settings, and consent record.
- `deleteAllUserData` removes DB, FTS, drafts, logs, temp MCP files, encrypted attachments, and leaves external `~/.claude` / `~/.codex` / `~/.gemini` directories untouched.

**Risks**:
- Deleting `pump.db` while the daemon holds an open SQLite handle on Windows throws `EBUSY` → `deleteAllUserData` must drain active sessions, close SQLite handle cleanly, remove files, and re-initialize an empty fresh DB (or cleanly exit & relaunch Electron via `relaunchDesktopApp()`).

---

### Phase 6 — Anonymized Usage-Data Sharing Client, Region Detection & Consent Persistence

**Goal**: Implement zero-network local region detection, strict allowlisted event schema, encrypted offline queue, inspectable payload preview, kill-switch handling, and first-run fallback consent banner (for users who install via raw `git clone` + `pnpm dev` bypassing the installer).

**Files to change / create**:
- `[NEW]` `packages/core/src/privacy/region.ts` — zero-network `detectConsentRegion()` combining OS region/locale (`Intl.DateTimeFormat`, `LC_*`/`LANG`) and IANA timezone against strict opt-in country/timezone sets (EU-27 + EEA + UK + CH + EU outermost regions + recommended BR/CA-QC/KR/IN/CN); fail-safe returns `{ mode: "opt_in", reason }` whenever uncertain or `UTC`.
- `[NEW]` `packages/core/src/privacy/telemetrySchema.ts` — strict Zod allowlist for every event type and property; rejects arbitrary strings, file paths, prompts, emails, or unknown keys at both client enqueue time and server ingest time.
- `[NEW]` `packages/core/src/privacy/telemetryUploader.ts` — manages:
  - Lazy creation of `installId` (UUIDv4) & `deletionSecret` **only after consent is true** (ePrivacy Art. 5(3) compliance!).
  - Hour-coarsened timestamps and bucketed durations.
  - Encrypted SQLite `telemetry_queue` (max 500 events FIFO) + `telemetry_sent_history` (ring buffer of last 20 batches for user inspection).
  - Batch flush every 6 hours or 50 events with exponential backoff; immediate no-op if `!consent` or `localOnly` or `SMP_DISABLE_TELEMETRY=1`.
  - Kill switch (`HTTP 410` or `X-SMP-Telemetry-Disable: 1`).
  - `requestServerDeletion()` (`DELETE /v1/install/:installId` with `X-SMP-Deletion-Secret`), `resetInstallId()`.
- `[MODIFY]` [packages/core/src/db/database.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/db/database.ts) & [schema.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/db/schema.ts) — add `telemetry_queue` and `telemetry_sent_history` tables.
- `[MODIFY]` [packages/core/src/daemon/server.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/daemon/server.ts) & [sessionRunner.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/daemon/sessionRunner.ts) — emit coarse telemetry events (`app_started`, `turn_completed`, `turn_failed`, `feature_used`) only when consented; wire `privacy.previewTelemetry`, `privacy.resetInstallId`, `privacy.deleteServerTelemetry`.
- `[NEW]` `packages/ui/src/components/TelemetryConsentBanner.tsx` — shown once only if `privacy-prefs.json` has `consentConfigured === false` (i.e. user ran from source without the installer); never sends anything before user makes a choice (defaults to OFF until saved).

**Schema / Protocol Changes**:
- New SQLite tables:
  - `telemetry_queue(id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE, event_type TEXT NOT NULL, payload_json TEXT NOT NULL, created_at INTEGER NOT NULL)`
  - `telemetry_sent_history(id INTEGER PRIMARY KEY AUTOINCREMENT, batch_id TEXT NOT NULL, payload_json TEXT NOT NULL, event_count INTEGER NOT NULL, status_code INTEGER NOT NULL, sent_at INTEGER NOT NULL)`
- RPCs: `privacy.previewTelemetry`, `privacy.resetInstallId`, `privacy.deleteServerTelemetry`.

**Tests** (`packages/core/src/__tests__/telemetry.test.ts`):
- Region detector tests: `de-DE`, `en-US` + `Europe/Berlin`, `en-GB` + `Europe/London`, `fr-CH`, `en-US` + `UTC` (fail-safe → opt-in), `fr-CA` + `America/Montreal`, `pt-BR`, vs `en-US` + `America/Denver` (opt-out eligible).
- Zero events queued and zero `installId` generated while `telemetryConsent === false`.
- Toggling consent OFF immediately purges `telemetry_queue` and stops network calls.
- Zod allowlist rejects payloads containing unexpected keys (`prompt`, `filePath`, `email`, `stack`).
- Local-only mode suppresses flush even when consent is ON.
- Kill switch `410 Gone` halts future flushes.

**Risks**:
- Drift between installer region detection (C#/PowerShell/Bash) and Node region detection → share a canonical JSON/list test fixture (`installer/region-rules.json` or documented table) verified against all 4 implementations.

---

### Phase 7 — Installer & Uninstaller Changes (Windows Setup Exe, PowerShell & macOS Script)

**Goal**: Add a transparent, GDPR/Planet49-compliant privacy & usage-sharing consent step to the Windows Setup wizard, PowerShell installer, and macOS installer, persisting choices to `~/.super-mega-pump/privacy-prefs.json` before first launch. *(Detailed design in Section 5.)*

**Files to change / create**:
- `[MODIFY]` [installer/setup-win/SuperMegaPumpSetup.cs](file:///C:/Stuff/Workspace/super-mega-pump/installer/setup-win/SuperMegaPumpSetup.cs) — add Wizard Page 2 ("Privacy & Usage Data", shifting Installing → 3, Done → 4), add zero-network Windows Geo/Timezone/Culture region detection, wire `-TelemetryConsent` & `-ConsentRegion` args to `install-windows.ps1`.
- `[MODIFY]` [installer/install-windows.ps1](file:///C:/Stuff/Workspace/super-mega-pump/installer/install-windows.ps1) & mirror [docs/install-windows.ps1](file:///C:/Stuff/Workspace/super-mega-pump/docs/install-windows.ps1) — accept `-TelemetryConsent`, `-ConsentRegion`, `-LocalOnly`; prompt interactively when run standalone in PowerShell without `-TelemetryConsent`; write `~/.super-mega-pump/privacy-prefs.json` before first run.
- `[MODIFY]` [installer/install-mac.sh](file:///C:/Stuff/Workspace/super-mega-pump/installer/install-mac.sh) — add zero-network macOS/Linux locale + `/etc/localtime` timezone region detection, interactive consent prompt (respecting non-interactive/CI flags `--telemetry=yes|no`), write `~/.super-mega-pump/privacy-prefs.json`.
- `[MODIFY]` [installer/uninstall-windows.ps1](file:///C:/Stuff/Workspace/super-mega-pump/installer/uninstall-windows.ps1) & mirror [docs/uninstall-windows.ps1](file:///C:/Stuff/Workspace/super-mega-pump/docs/uninstall-windows.ps1) — when `-RemoveData` is selected, also remove Electron `userData` (`%APPDATA%\Super Mega Pump`) so Chromium caches/keychain artifacts aren't left behind, and document recovery key / data deletion clearly.
- `[MODIFY]` [installer/build-win-setup.ps1](file:///C:/Stuff/Workspace/super-mega-pump/installer/build-win-setup.ps1) — ensure `csc.exe` links required `.NET` assemblies (`System.dll`, `System.Drawing.dll`, `System.Windows.Forms.dll`, `System.Core.dll` if needed).

**Tests**:
- PowerShell Pester / unit test for `Get-SmpConsentRegion` across EU/EEA/UK/CH/BR/QC/US/UTC test vectors.
- Bash test script for `install-mac.sh` region detection helper across `AppleLocale`, `LANG`, and TZ symlink vectors.
- Manual compilation check of `build-win-setup.ps1` and wizard walkthrough on Windows + macOS.

**Risks**:
- Remember [docs/install-windows.ps1](file:///C:/Stuff/Workspace/super-mega-pump/docs/install-windows.ps1) and [docs/uninstall-windows.ps1](file:///C:/Stuff/Workspace/super-mega-pump/docs/uninstall-windows.ps1) are mirrors of `installer/` — keep them strictly in sync (add a CI check verifying byte equality!).

---

### Phase 8 — EU Ingest Backend, Privacy Policy Rewrite & Compliance Documentation

**Goal**: Deploy the minimal EU-resident telemetry ingestion backend, rewrite `docs/privacy.html` to satisfy GDPR Art. 13, and create internal RoPA / compliance artifacts. *(Detailed designs in Sections 6, 7, and 8.)*

**Files to change / create**:
- `[NEW]` `services/telemetry-ingest/` (or separate private/public repo `super-mega-pump-telemetry`) — minimal TypeScript/Node (Fastify or native `node:http`) ingest API + Postgres/ClickHouse schema + daily retention purge script + Caddy config (zero IP logging) + Dockerfile/systemd unit for Hetzner EU.
- `[MODIFY]` [docs/privacy.html](file:///C:/Stuff/Workspace/super-mega-pump/docs/privacy.html) — full GDPR Art. 13 rewrite (see Section 8).
- `[MODIFY]` [docs/index.html](file:///C:/Stuff/Workspace/super-mega-pump/docs/index.html) — update installer description to mention local DB encryption and optional anonymized usage metrics.
- `[NEW]` `docs/compliance/ropa.md` — GDPR Art. 30 Record of Processing Activities + DPA tracking log + sub-processor register.

**Tests**:
- Backend integration tests: Zod validation rejects disallowed fields (`prompt`, `path`, `email`), rate limiter uses ephemeral hashed IP and writes zero IPs to DB/logs, `DELETE /v1/install/:id` verifies `deletionSecret` hash and purges rows, `GET /v1/install/:id/export` returns user's raw rows, 90-day purge job deletes expired rows.

**Risks**:
- Launching telemetry before `docs/privacy.html`, DPA, privacy email, and (if using `installId`) EU Art. 27 Representative are live would create immediate GDPR exposure → **hard release gate**: keep `TELEMETRY_ENDPOINT` disabled (`null`) in client builds until Section 7 compliance checklist is 100% signed off!

---

## 5. Installer Changes (Windows Setup Exe and macOS Script)

### 5.1 Zero-Network Region Detection Specification

Runs **100% offline** using OS configuration only — zero GeoIP HTTP requests before consent!

- **Opt-In Country Set (`OPT_IN_COUNTRIES`)**:
  - **EU-27**: `AT, BE, BG, HR, CY, CZ, DK, EE, FI, FR, DE, GR, HU, IE, IT, LV, LT, LU, MT, NL, PL, PT, RO, SK, SI, ES, SE`
  - **EEA (non-EU)**: `IS, LI, NO`
  - **UK & Crown Dependencies / Gibraltar**: `GB, GG, JE, IM, GI`
  - **Switzerland**: `CH`
  - **EU Outermost Regions**: `GP, MQ, GF, RE, YT, MF`
  - **Recommended Additional Strict Opt-In Countries (per Decision D3)**: `BR` (LGPD), `CA` (Quebec Law 25 — or specifically `CA` when timezone is `America/Toronto|Montreal|Nipigon|Thunder_Bay|Blanc-Sablon` or locale `fr-CA`), `KR` (PIPA), `IN` (DPDP), `CN` (PIPL).
- **Opt-In Timezone Set**:
  - **Windows `TimeZoneInfo.Local.Id`**: `GMT Standard Time`, `Greenwich Standard Time`, `W. Europe Standard Time`, `Central Europe Standard Time`, `Central European Standard Time`, `Romance Standard Time`, `FLE Standard Time`, `GTB Standard Time`, `E. Europe Standard Time`, `Azores Standard Time`, `UTC` *(fail-safe!)*.
  - **IANA Timezones (macOS/Linux/Node)**: `Europe/*` (excluding non-EEA only if desired, safer to include all `Europe/*`!), `Atlantic/Reykjavik`, `Atlantic/Canary`, `Atlantic/Madeira`, `Atlantic/Azores`, `Atlantic/Faroe`, `America/Guadeloupe`, `America/Martinique`, `America/Cayenne`, `Indian/Reunion`, `Indian/Mayotte`, `UTC`, `Etc/UTC`, `Etc/GMT`, plus `America/Sao_Paulo` etc. if BR included, `Asia/Seoul`, `Asia/Kolkata`, `Asia/Shanghai` if KR/IN/CN included.
- **Fail-Safe Decision Rule**:
  1. Read Country (GeoID / `RegionInfo` / `AppleLocale` / `LC_*`), Timezone, and UI Culture Country.
  2. If **any** detected signal is in `OPT_IN_COUNTRIES` or `OPT_IN_TIMEZONES` → **`opt_in` (UNCHECKED)**.
  3. If Country is empty/unknown or Timezone is empty/ambiguous (`UTC`) → **`opt_in` (UNCHECKED)**.
  4. Otherwise (positively identified outside opt-in jurisdictions) → **`opt_out_eligible` (PRE-CHECKED)** (or always `opt_in` if owner picks Decision D3a).

### 5.2 Windows Setup Wizard ([installer/setup-win/SuperMegaPumpSetup.cs](file:///C:/Stuff/Workspace/super-mega-pump/installer/setup-win/SuperMegaPumpSetup.cs))

- **Wizard Flow Update** (`int page` in `SetupForm`):
  - `0`: Welcome
  - `1`: Import your existing chats *(unchanged)*
  - `2`: **Privacy & Usage Data *(NEW)*** — `backBtn.Visible = true`, `nextBtn.Text = "Install"` (page 1's button changes back to `"Next >"`).
  - `3`: Installing...
  - `4`: Done
- **Windows Region Detection helper (`DetectConsentRegion()`)**:
  - Reads Windows user geo ISO-2 from registry `HKCU\Control Panel\International\Geo\Name` (Windows 10/11 stores ISO-3166 alpha-2 directly, e.g., `"DE"`, `"US"`), plus `RegionInfo.CurrentRegion.TwoLetterISORegionName`, plus `CultureInfo.CurrentCulture.Name`, plus `TimeZoneInfo.Local.Id`.
  - Applies the Fail-Safe Decision Rule above.
- **Page 2 UI Layout** (matches `620x440` WinForms dialog):
  - Title: `"Privacy & Usage Data"`
  - Summary text: *"Your local chat database is always encrypted on your computer. Super Mega Pump never collects your prompts, code, file paths, or conversations."*
  - Checkbox `telemetryCheck`:
    - `Checked = (region.Mode == ConsentMode.OptOutEligible)` (**strictly `false` for EU/EEA/UK/CH & unknown!**)
    - Label: `"Share anonymized usage metrics (app version, OS, feature & provider counts, error categories) to help improve Super Mega Pump"`
  - Explicit plain-language bullet block below checkbox:
    - What is sent: version, OS, anonymous random install ID, feature/provider counts, error categories.
    - What is **never** sent: prompts, code, file names, chat history, credentials, IP addresses.
    - Retention: 90 days; hosted in the EU. You can inspect payloads, turn this off, or delete server data anytime in **Settings → Privacy**.
  - Clickable `LinkLabel` opening `https://michaelkatic.github.io/super-mega-pump/privacy.html` in the default browser.
  - Optional secondary checkbox: `"Start in Local-only mode (block all cloud AI providers; use local Ollama & Whisper only)"` (unchecked by default).
- **Passing Choices to `install-windows.ps1`** (`StartInstall()`, L343–370):
  - Append `-TelemetryConsent "<1|0>" -ConsentRegion "<iso-or-unknown>" -ConsentMode "<opt_in|opt_out>" -LocalOnly "<1|0>"` to the `powershell.exe` argument string.

### 5.3 PowerShell Installer ([installer/install-windows.ps1](file:///C:/Stuff/Workspace/super-mega-pump/installer/install-windows.ps1) & [docs/install-windows.ps1](file:///C:/Stuff/Workspace/super-mega-pump/docs/install-windows.ps1))

- Add `param(...)` entries:
  - `[string]$TelemetryConsent = ""` (`"1"` or `"0"`)
  - `[string]$ConsentRegion = ""`
  - `[string]$ConsentMode = ""`
  - `[string]$LocalOnly = "0"`
- When run directly via PowerShell (not via `SuperMegaPump-Setup.exe`, so `$TelemetryConsent` is empty):
  - Compute region locally via `Get-SmpConsentRegion` (`HKCU:\Control Panel\International\Geo` `Name` + `[System.Globalization.RegionInfo]::CurrentRegion.TwoLetterISORegionName` + `[TimeZoneInfo]::Local.Id`).
  - If interactive (`[Environment]::UserInteractive`): print clear summary + Privacy Policy URL and prompt:
    - For `opt_in` regions: `Share anonymized usage metrics? [y/N]` (default **N** — pressing Enter opts OUT!).
    - For `opt_out` regions: `Share anonymized usage metrics? [Y/n]` (default **Y** — pressing Enter opts IN; typing `n` opts OUT).
  - If non-interactive / unattended and `-TelemetryConsent` was not explicitly passed: **fail-safe to `false` (`0`)**!
- Write `~/.super-mega-pump/privacy-prefs.json` right beside `import-prefs.json` (L109–121):
  ```json
  {
    "version": 1,
    "localOnly": false,
    "allowManualGitInLocalOnly": false,
    "cliTelemetry": { "claude": true, "codex": true, "agy": true },
    "telemetry": {
      "enabled": false,
      "consentConfigured": true,
      "consentVersion": "2026-12-v1",
      "consentTimestamp": 1798660000000,
      "consentSource": "installer",
      "regionDetected": "DE",
      "defaultMode": "opt_in"
    }
  }
  ```

### 5.4 macOS / Linux Installer ([installer/install-mac.sh](file:///C:/Stuff/Workspace/super-mega-pump/installer/install-mac.sh))

- Accept optional CLI flags: `--telemetry=yes|no`, `--local-only`, `--non-interactive`.
- Implement `detect_consent_region()` with zero network calls:
  - Country from `defaults read -g AppleLocale 2>/dev/null` (macOS, extract `_XX`) or `${LC_ALL:-${LC_MEASUREMENT:-${LANG:-}}}` (extract `_XX`).
  - Timezone from `readlink /etc/localtime 2>/dev/null` (extract `zoneinfo/<Area>/<City>`) or `${TZ:-}`.
  - Apply identical fail-safe opt-in check against EU/EEA/UK/CH (+ recommended BR/CA-QC/KR/IN/CN) and `UTC`/unknown.
- If `--telemetry` not passed and stdin is a TTY (`[ -t 0 ]`):
  - Print short privacy notice + `https://michaelkatic.github.io/super-mega-pump/privacy.html`.
  - Prompt `[y/N]` for `opt_in` regions, `[Y/n]` for `opt_out` regions.
- If non-interactive without `--telemetry=yes`: **fail-safe to `false`**.
- Write `$HOME/.super-mega-pump/privacy-prefs.json` (respecting `$PUMP_HOME_DIR`) with `chmod 600`.
- Also note: update `SuperMegaPump.command` launcher snippet to cap/rotate `launcher.log` instead of appending forever.

---

## 6. Backend (Minimal EU Anonymized Telemetry Ingest)

SMP currently has **zero servers**. Keep the backend minimal, stateless at the HTTP layer, EU-resident, and auditable.

### 6.1 Hosting & Network Architecture
- **Hosting**: **Hetzner Cloud (Falkenstein `fsn1` or Helsinki `hel1`, Germany/Finland — EU-owned, ISO 27001, self-service GDPR AVV/DPA)**, single CX22/CPX11 VM (~€4–6/mo) + managed EU volume backup (encrypted), OR **Scaleway (`fr-par`, France — EU-owned, GDPR DPA)** Serverless Containers + Managed PostgreSQL.
- **Reverse Proxy (Caddy)**:
  - Automatic TLS 1.3 (Let's Encrypt), HSTS, strict max body size (`64 KB`), **access logs completely disabled** (`log { output discard }`) or stripped of client IP/User-Agent.
  - Zero third-party CDNs or US-hosted proxies in front of the ingest endpoint (avoids IP transfer to US CDN logs!).
- **IP Handling & Abuse Protection**:
  - Client IP is **never written to disk, logs, or database**.
  - In-memory rate limiting (e.g., 20 requests/hour per hashed `/24` IPv4 or `/48` IPv6 prefix using an ephemeral daily RAM-only HMAC key rotated every 24h) prevents flood/DDoS without storing any IP.

### 6.2 Endpoints
1. **`POST /v1/events`** — Ingest batch of up to 50 events:
   - Strict Zod validation (rejects unknown fields, strings > 64 chars, path-like strings `/\//` or `/\\/` or emails `/@/` in any property as a second defensive guard!).
   - Stores `{ received_at, schema_version, install_id, deletion_token_hash, app_version, os, arch, consent_version, event_type, hour_bucket, props_json }`.
   - Returns `202 Accepted` + optional kill-switch header `X-SMP-Telemetry-Status: active | disabled`.
2. **`DELETE /v1/install/:installId`** — Data subject erasure (GDPR Art. 17):
   - Requires header `X-SMP-Deletion-Secret: <64-hex>` matching stored `sha256(secret) === deletion_token_hash` (constant-time compare).
   - Synchronously executes `DELETE FROM raw_events WHERE install_id = $1;` and returns `200 { deletedCount }`.
3. **`GET /v1/install/:installId/export`** — Data subject access/portability (GDPR Art. 15/20):
   - Authenticated with the same `X-SMP-Deletion-Secret` header.
   - Returns all raw rows still within the 90-day retention window for that `installId` as JSON.
4. **`GET /v1/health`** — Internal uptime check (returns `200 { ok: true }`).

### 6.3 Strict Event Schema (Allowlisted)
```json
{
  "schemaVersion": 1,
  "installId": "550e8400-e29b-41d4-a716-446655440000",
  "deletionTokenHash": "<sha256-hex-of-local-secret>",
  "batchId": "7c9e6679-7425-40de-944b-e07fc1f90ae7",
  "app": {
    "version": "0.1.3",
    "os": "win32",
    "arch": "x64",
    "consentVersion": "2026-12-v1"
  },
  "events": [
    {
      "eventId": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
      "type": "turn_completed",
      "hourBucket": "2026-12-30T20:00:00Z",
      "props": {
        "provider": "claude",
        "modelTier": "balanced",
        "routingSource": "task_rule",
        "fallbackTriggered": false,
        "durationBucket": "5s_15s",
        "hadImages": false,
        "toolCallCountBucket": "1_5",
        "outcome": "completed"
      }
    }
  ]
}
```
- **Allowed `type` enums**: `app_started`, `turn_completed`, `turn_failed` (`errorCategory` enum only, never stack traces or messages), `feature_used` (`feature` enum: `dictation_local | dictation_cloud | image_gen | side_chat | rewind | git_review | import_chats | local_only_enabled`), `provider_availability` (4 booleans: `claude`, `codex`, `agy`, `ollama`), `consent_changed`.
- **Forbidden (enforced by schema + regex guard)**: prompts, responses, code, file paths, repo names, git remotes, usernames, hostnames, emails, API keys, MCP server names/commands, URLs, IP addresses, exact timestamps.

### 6.4 Retention, Aggregation, Batching, Offline Queue & Kill Switch
- **Retention**:
  - Raw rows in `raw_events`: **90 days** — daily cron executes `DELETE FROM raw_events WHERE received_at < NOW() - INTERVAL '90 days'`.
  - Daily aggregated rollups (`daily_rollups`: date, `app_version`, `os`, `event_type`, `props_summary`, `event_count`, `distinct_install_count` with **k-anonymity suppression**: drop buckets where `distinct_install_count < 10`, zero `install_id` stored): retained up to **24 months**.
- **Client Batching & Offline Queue**:
  - Encrypted SQLite `telemetry_queue`, capped at 500 events (oldest dropped if offline long-term).
  - Flush cadence: every 6 hours (+ random 0–30 min jitter) or at 50 queued events; exponential backoff (5m → 30m → 2h → 6h) on transient failures.
  - Zero network calls when offline, when `localOnly === true`, or when consent is `false`.
- **Kill Switch**:
  - Server can set env `TELEMETRY_KILL_SWITCH=1` (returns `410 Gone` + `X-SMP-Telemetry-Disable: 1`) → client stops queuing and pauses uploads for 7 days (or until next app version).
  - Local user kill switch: **Settings → Privacy** toggle OR env var `SMP_DISABLE_TELEMETRY=1`.
- **Full User Inspectability**:
  - **Settings → Privacy → Inspect Payload** renders the exact JSON that would be transmitted next (plus a scrollable history of the last 20 transmitted batches from `telemetry_sent_history`).

---

## 7. Compliance Checklist (EU GDPR, ePrivacy, AI Act & Global Jurisdictions)

> *Note: This is an engineering and legal-readiness checklist, not formal legal advice. Have EU privacy counsel review the final Privacy Policy, Art. 27 appointment, and DPA before enabling the telemetry endpoint in production.*

### 7.1 GDPR & ePrivacy Directive
- [ ] **Lawful Basis (GDPR Art. 6(1)(a))**: Rely exclusively on explicit **Consent** for usage telemetry (never Legitimate Interest for non-essential analytics).
- [ ] **ePrivacy Directive Art. 5(3) & EDPB Guidelines 2/2023**: Because Art. 5(3) covers desktop apps reading/writing local identifiers, **do NOT generate `installId`, write telemetry state, or queue events** before opt-in consent is granted (only strictly necessary local DB/key/preference storage is exempt).
- [ ] **CJEU Planet49 (C-673/17)**: EU/EEA/UK/CH installer checkbox is **strictly unchecked (opt-in)**; pressing Enter in CLI installers defaults to **No**; unknown/UTC region fails safe to **unchecked**.
- [ ] **Freely Given Consent (GDPR Art. 7(4))**: Database encryption, Local-only mode, and all app features work identically whether telemetry is ON or OFF (zero coupling/detriment).
- [ ] **Demonstrable Consent (GDPR Art. 7(1))**: Record local audit metadata (`consentVersion`, `consentTimestamp`, `consentSource`, `regionDetected`, `defaultMode`) whenever consent is given or changed.
- [ ] **Withdrawal as Easy as Giving Consent (GDPR Art. 7(3))**: Single toggle in **Settings → Privacy** stops collection immediately, purges local queue, and offers 1-click deletion of server rows.
- [ ] **Data Minimisation & Purpose Limitation (GDPR Art. 5(1)(b)-(c))**: Strict Zod allowlist, no content/paths/IPs, hour-coarsened timestamps, bucketed durations.
- [ ] **Storage Limitation (GDPR Art. 5(1)(e))**: Automated 90-day raw-event deletion job on server; k-anonymity floor (`>= 10` installs) on rollups.
- [ ] **Security & Privacy by Design (GDPR Art. 25 & Art. 32)**: SQLCipher AES-256 DB encryption at rest, OS keychain protection, no plaintext leaks in `uiCache`/`ui-prefs`/`tmp/mcp-*.json`, TLS 1.3 in transit, zero IP logging.
- [ ] **Data Subject Rights (GDPR Art. 15, 17, 20, 77)**:
  - Access & Portability: in-app **Export My Data** + `GET /v1/install/:id/export`.
  - Erasure: in-app **Delete All My Data** (fixing `session_fts` leak!) + `DELETE /v1/install/:id`.
  - Complaint right: disclose right to complain to an EU/UK/CH Supervisory Authority in `docs/privacy.html`.
- [ ] **Data Processing Agreement (GDPR Art. 28)**: Execute free electronic DPA/AVV with the EU hosting provider (Hetzner / Scaleway) before collecting any events; retain signed PDF.
- [ ] **EU & UK Representative (GDPR Art. 27 / UK GDPR Art. 27)**:
  - If controller is outside the EU/EEA and collects `installId` telemetry from EU users: **appoint a written EU Art. 27 Representative** (ongoing telemetry is systematic, not "occasional", so Art. 27(2)(a) does not exempt it!) and publish their contact details in `docs/privacy.html` (and a UK Art. 27 Rep if collecting from UK users).
  - *(Avoidable if owner chooses Decision D2b — truly identifier-free anonymous pings with no personal data processed server-side — confirm with counsel!)*
- [ ] **International Transfers (GDPR Chapter V)**: Host data in EU-owned infrastructure AND ensure any non-EU controller/maintainer accesses only truly anonymous aggregated dashboards (or establish valid transfer safeguards if accessing raw `installId` rows from outside the EU).
- [ ] **Records of Processing Activities (GDPR Art. 30)**: Maintain `docs/compliance/ropa.md` listing each processing activity, purpose, categories, recipients, retention, and TOMs.
- [ ] **Independent Third-Party Controllers**: Clearly disclose in Privacy Policy and per-conversation Data-Flow UI that Anthropic, OpenAI, Google, GitHub, and external MCP server operators act as **separate independent data controllers** under the user's own accounts and terms.

### 7.2 Non-EU Privacy Jurisdictions
- [ ] **UK (UK GDPR & PECR)** and **Switzerland (revFADP)**: Included in strict opt-in set alongside EU-27 + EEA (`IS, LI, NO`).
- [ ] **Brazil (LGPD)**, **Quebec, Canada (Law 25)**, **South Korea (PIPA)**, **India (DPDP Act 2023)**, **China (PIPL)**: Flagged as opt-in / affirmative-consent regimes — include in opt-in set (or adopt global opt-in per Decision D3).
- [ ] **California (CPRA) & US State Laws (CO, CT, VA, TX, etc.)**: Opt-out permitted for first-party analytics not sold/shared for cross-context advertising; state clearly in Privacy Policy that SMP **never sells or shares personal data for advertising** and honor opt-out via installer & Settings toggle.

### 7.3 EU AI Act (Regulation (EU) 2024/1689 — Art. 50 Applicable Since Aug 2, 2026)
- [ ] **Classification**: SMP is a free, MIT-licensed local orchestration client over user-installed CLIs/Ollama — not a GPAI model provider and not a high-risk AI system (Annex III).
- [ ] **Art. 50(1) Interaction Transparency**: Clearly identify the active AI provider and model on every message and in the new per-conversation Data-Flow panel.
- [ ] **Art. 50(2) Synthetic Media Provenance**: In [packages/core/src/imagegen/imageGen.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/imagegen/imageGen.ts) and [backends.ts](file:///C:/Stuff/Workspace/super-mega-pump/packages/core/src/imagegen/backends.ts), **preserve upstream C2PA/EXIF/watermark metadata** on generated images (do not re-encode/strip metadata) and note in docs that users publishing AI-generated images/public-interest text externally carry deployer disclosure duties under Art. 50(4).

---

## 8. Privacy Policy Outline (`docs/privacy.html` Rewrite)

Replace the current "no servers, no accounts and no telemetry" statement in [docs/privacy.html](file:///C:/Stuff/Workspace/super-mega-pump/docs/privacy.html) with the following GDPR Art. 13-compliant structure:

1. **Header & Plain-English Summary**
   - Effective date, version ID (`2026-12-v1`), link to Git commit history of policy changes.
   - Short summary: local-first, encrypted database on your machine, optional anonymized usage metrics (opt-in in EU/EEA/UK/CH & strict regions; off completely in Local-only mode), zero prompts/code/files ever sent to SMP.
2. **Who We Are (Data Controller & Contacts — GDPR Art. 13(1)(a) & Art. 27)**
   - Legal name / entity of SMP operator + postal address.
   - Dedicated private privacy email (`privacy@<domain>` — *not* public GitHub Issues).
   - EU Representative & UK Representative name, postal address, and email (if controller is outside EU/UK and `installId` telemetry is active).
3. **Data Stored Locally on Your Device**
   - Exact directory (`~/.super-mega-pump/`), SQLCipher AES-256 encryption at rest, OS keychain protection (`safeStorage`), recovery key responsibility.
   - Honest disclosure of unencrypted local items: operational logs (no prompts/secrets), `<project>/.smp-attachments/` (auto-excluded from git), `AI_TOOLING.pump.md`, SMP-managed CLI profile dirs, and external third-party CLI folders (`~/.claude`, `~/.codex`, `~/.gemini`) which SMP never alters.
   - How to export or permanently delete all local data (**Settings → Privacy** or uninstaller `-RemoveData`).
4. **Optional Anonymized Usage Metrics Sent to SMP (GDPR Art. 13(1)(c)–(f) & ePrivacy Art. 5(3))**
   - **Exact data collected**: random `installId`, app version, OS/arch, consent version, coarse hour-bucketed counts of features/providers/model tiers/duration buckets/error categories.
   - **Explicitly never collected**: prompts, responses, source code, file paths, repo names, usernames, credentials, IP addresses.
   - **Purpose**: understand platform/provider compatibility, prioritize bug fixes, measure feature reliability.
   - **Legal basis**: **Consent** (GDPR Art. 6(1)(a) & ePrivacy Art. 5(3)); how consent is collected (opt-in in EU/EEA/UK/CH and strict regions), how to inspect exact payloads in-app, and how to withdraw anytime in **Settings → Privacy** (or via Local-only mode).
   - **Hosting & Processor (Recipient)**: EU-owned hosting provider (e.g., Hetzner Online GmbH, Germany/Finland) under a GDPR Art. 28 DPA; zero IP logging.
   - **Retention**: 90 days for raw install-scoped events; up to 24 months for anonymized aggregate rollups (k-anonymity >= 10 installs).
   - **International Transfers**: Stored in the EU; explain transfer safeguards (or non-personal aggregated access) if maintainer is outside the EU.
5. **Third-Party Services (Independent Data Controllers)**
   - Explicitly explain that SMP does not receive your conversations, and when you choose to use cloud tools, your machine connects directly to independent controllers under *their* terms & privacy policies (link directly to each):
     - **Anthropic** (Claude Code, optional auto-titler/cleanup/usage endpoints)
     - **OpenAI** (Codex CLI, optional Whisper API / ChatGPT image gen)
     - **Google** (Antigravity `agy` / Nano Banana)
     - **GitHub** (`gh` CLI, PRs, Issue Reporter, Pages website, release/Whisper binary downloads)
     - **Hugging Face** (optional local Whisper GGML model downloads)
     - **User-configured MCP servers** & **Chrome browser extension** (`127.0.0.1` local bridge only; agent-read page content goes to whichever AI provider you use)
     - **Ollama & Local Whisper** (100% local unless you configure a remote `OLLAMA_HOST`).
   - Mention SMP's **Local-only mode**, **per-conversation Data-Flow panel**, and **default CLI telemetry suppression** (including honest caveats for account-level settings in Claude/Codex/Antigravity).
6. **Your Privacy Rights (GDPR, UK GDPR, Swiss FADP, LGPD, CPRA & Others)**
   - Access & Data Portability (in-app **Export My Data** + server export via `installId` / email).
   - Deletion / Erasure (in-app **Delete All My Data** + instant server purge).
   - Withdrawal of Consent (1-click toggle in **Settings → Privacy**).
   - Rectification, Restriction, Objection (via `privacy@<domain>`).
   - Right to lodge a complaint with your local Data Protection Supervisory Authority (link to EDPB member directory / ICO / FDPIC).
   - Statement that SMP does **not** sell or share personal data for cross-context behavioral advertising and performs **no** automated decision-making or profiling (GDPR Art. 22).
7. **Children**
   - Developer tool not directed at individuals under 16 (or applicable digital consent age).
8. **Changes to This Policy**
   - Material changes bump `consentVersion` and are tracked publicly in `docs/privacy.html` Git history; if telemetry scope ever expands, fresh consent will be requested before collecting new categories.

---

## 9. Open Risks

1. **Key Loss Leading to Unrecoverable Local History**: Users who wipe/reinstall their OS or reset their macOS Login Keychain without exporting their Recovery Key will permanently lose access to `pump.db`. *Mitigation*: proactive, non-annoying reminder badge in Settings → Privacy until recovery key is exported + safe unlock dialog that never auto-deletes unreadable DBs.
2. **Linux `safeStorage` Availability Variance**: On minimal Linux desktops (i3/Hyprland/headless/WSL without `gnome-keyring` or `kwallet`), Electron's `safeStorage.getSelectedStorageBackend()` silently falls back to `"basic_text"` (hardcoded `'peanuts'` key in Chromium!). *Mitigation*: explicitly inspect `safeStorage.getSelectedStorageBackend()`; treat `"basic_text"` as **unavailable** and trigger the explicit passphrase or warned fallback-keyfile tier instead of pretending it's OS-keychain protected!
3. **Standalone CLI (`smp daemon start`) vs Electron `safeStorage` Friction**: Spawning a short-lived Electron `--unseal-db-key` helper on cold `smp daemon start` adds ~300–500 ms startup time and requires a display server on Linux. *Mitigation*: reuse already-running daemon first; support passphrase / `--key-stdin` on headless Linux.
4. **Native Module Prebuild / Packaging Trap**:
   - Replacing `better-sqlite3` with `better-sqlite3-multiple-ciphers` requires updating `pnpm-workspace.yaml` `allowBuilds` and verifying Windows x64 + macOS arm64/x64 + Linux prebuilds on Node 20–24.
   - Note also the existing Electron Forge trap in [apps/desktop/package.json](file:///C:/Stuff/Workspace/super-mega-pump/apps/desktop/package.json#L14) (unused `"@pump/core": "workspace:*"` dependency causes `@electron/rebuild` to rebuild native modules for Electron ABI if `electron-forge package`/`make` is run while `extraResource` copies only `packages/core/dist`). Track removing unused `@pump/core` from `apps/desktop/package.json` or explicitly shipping Node-API prebuilds.
5. **Hidden / Future Egress Regressions Breaking Local-Only Mode**: This audit already found 6 background cloud callers outside `SessionRunner` (including `summarizeIssueWithLocalModel` secretly calling Claude Haiku!). Future features could re-introduce unguarded `fetch` / `spawn("claude")` calls. *Mitigation*: add a Vitest architecture test scanning `packages/core/src` for direct `fetch(` / `spawn(` / `execFile(` calls not routed through guarded privacy helpers.
6. **Upstream CLI Telemetry Flag Drift & Account-Level Overrides**: Codex `-c` schema keys and Antigravity `--settings` keys are controlled by OpenAI and Google and can change without notice; Google Antigravity ignores local `settings.json` telemetry flags for many Google Account sign-ins. *Mitigation*: graceful fallback on unrecognized CLI config flags + explicit, honest UI copy pointing users to account-level settings (`claude.ai`, OpenAI settings, `agy` → `/config`).
7. **False Negatives in Offline Region Detection**: A user in Germany using English Windows (`en-US`), a US keyboard, and `UTC` or travel timezone could be misclassified if only one signal were checked. *Mitigation*: union across OS GeoID + Timezone + Culture, with fail-safe default to **opt-in (unchecked)** for `UTC`/unknown — or eliminate this risk completely by choosing **global opt-in (Decision D3a)**.
8. **Art. 27 EU/UK Representative & Cross-Border Admin Access**: Operating a telemetry server with `installId` from outside the EU without an Art. 27 representative or exposing raw EU rows to a non-EU admin machine creates direct GDPR enforcement exposure. *Mitigation*: hard launch gate — do not activate the telemetry endpoint until legal sign-off on Decision D2 (either appoint Art. 27 rep + aggregate-only non-EU dashboards, OR go completely identifier-free).
9. **Windows Installer Mirror Drift**: [docs/install-windows.ps1](file:///C:/Stuff/Workspace/super-mega-pump/docs/install-windows.ps1) and [docs/uninstall-windows.ps1](file:///C:/Stuff/Workspace/super-mega-pump/docs/uninstall-windows.ps1) duplicate `installer/*.ps1`; if updated unevenly, PowerShell one-liner users could miss the consent prompt. *Mitigation*: add a CI/test check verifying `installer/install-windows.ps1 === docs/install-windows.ps1` (and same for uninstall).
