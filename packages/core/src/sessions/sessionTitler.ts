import { spawn } from "node:child_process";
import type { Session } from "@pump/shared";
import type { PumpStore } from "../db/repositories.js";
import { isInternalHelperPrompt } from "../collector/noiseFilter.js";

const KEY_AUTO_RENAME_IMPORTED = "chat.autoRenameImported";
const KEY_MORPHING = "chat.morphingNames";
const markerKey = (sessionId: string) => `title_auto:${sessionId}`;

/** New messages required before a morphing title is regenerated. */
const MORPH_MIN_NEW_MESSAGES = 4;
const BACKFILL_LIMIT = 40;
const MAX_TRANSCRIPT_CHARS = 14_000;
const PER_MESSAGE_CHARS = 400;

export interface ChatNamingSettings {
  autoRenameImported: boolean;
  morphingNames: boolean;
}

export function buildTitleTranscript(
  messages: Array<{ role: "user" | "assistant"; text: string }>,
): string {
  const lines = messages
    .map((m) => ({
      role: m.role,
      text: m.text.replace(/\s+/g, " ").trim().slice(0, PER_MESSAGE_CHARS),
    }))
    .filter((m) => m.text)
    .map((m) => `${m.role === "user" ? "User" : "AI"}: ${m.text}`);
  let total = lines.reduce((n, l) => n + l.length + 1, 0);
  if (total <= MAX_TRANSCRIPT_CHARS) return lines.join("\n");
  // Too long: keep the opening and as much of the most recent history as fits
  const head = lines.slice(0, 6);
  const tail: string[] = [];
  total = head.reduce((n, l) => n + l.length + 1, 0);
  for (let i = lines.length - 1; i >= 6; i--) {
    total += lines[i]!.length + 1;
    if (total > MAX_TRANSCRIPT_CHARS) break;
    tail.unshift(lines[i]!);
  }
  return [...head, "[…earlier middle of the conversation omitted…]", ...tail].join("\n");
}

export function cleanTitle(raw: string): string | null {
  const first = raw.split(/\r?\n/).find((l) => l.trim()) ?? "";
  const cleaned = first
    .replace(/^(title|name)\s*:\s*/i, "")
    .replace(/^["'`*#\s]+|["'`*.\s]+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 72);
  return cleaned.length >= 3 ? cleaned : null;
}

function generateWithClaude(transcript: string): Promise<string | null> {
  return new Promise((resolve) => {
    const prompt = [
      "Write a short, specific title (3 to 7 words) for the conversation below.",
      "No quotes, no trailing punctuation. Reply with ONLY the title.",
      "",
      transcript,
    ].join("\n");
    let out = "";
    let done = false;
    const finish = (v: string | null) => {
      if (done) return;
      done = true;
      resolve(v);
    };
    try {
      const child = spawn(
        "claude",
        ["--print", "--output-format", "text", "--model", "haiku", "--no-session-persistence"],
        { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] },
      );
      const timer = setTimeout(() => {
        child.kill();
        finish(null);
      }, 30_000);
      child.stdout.on("data", (d: Buffer) => {
        out += d.toString();
      });
      child.on("error", () => {
        clearTimeout(timer);
        finish(null);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        finish(code === 0 ? cleanTitle(out) : null);
      });
      child.stdin.on("error", () => {});
      child.stdin.end(prompt);
    } catch {
      finish(null);
    }
  });
}

/**
 * Names conversations from their contents. Never touches a title the user set
 * (`titleCustom`). Work is queued and run one chat at a time.
 */
export class SessionTitler {
  private readonly queue: string[] = [];
  private readonly queued = new Set<string>();
  private draining = false;

  constructor(
    private readonly store: PumpStore,
    private readonly emitSession: (session: Session) => void,
    private readonly generate: (transcript: string) => Promise<string | null> = generateWithClaude,
  ) {}

  getSettings(): ChatNamingSettings {
    return {
      autoRenameImported: this.store.getSetting(KEY_AUTO_RENAME_IMPORTED) === "1",
      morphingNames: this.store.getSetting(KEY_MORPHING) === "1",
    };
  }

  setSettings(patch: Partial<ChatNamingSettings>): ChatNamingSettings {
    const before = this.getSettings();
    if (patch.autoRenameImported !== undefined) {
      this.store.setSetting(KEY_AUTO_RENAME_IMPORTED, patch.autoRenameImported ? "1" : "0");
    }
    if (patch.morphingNames !== undefined) {
      this.store.setSetting(KEY_MORPHING, patch.morphingNames ? "1" : "0");
    }
    const after = this.getSettings();
    if (after.autoRenameImported && !before.autoRenameImported) this.backfillImported();
    return after;
  }

  /** A chat was imported from another tool (or gained new imported messages). */
  onImported(session: Session): void {
    if (!this.getSettings().autoRenameImported) return;
    if (session.titleCustom || session.source === "pump") return;
    if (isInternalHelperPrompt(session.title)) return;
    if (this.store.getSetting(markerKey(session.id)) !== null) return;
    this.enqueue(session.id);
  }

  /** A turn finished: refresh the title if morphing names are on. */
  onTurnCompleted(sessionId: string): void {
    if (!this.getSettings().morphingNames) return;
    const session = this.store.getSession(sessionId);
    if (!session || session.titleCustom) return;
    const count = this.messageCount(sessionId);
    const last = Number(this.store.getSetting(markerKey(sessionId)) ?? "0") || 0;
    if (last > 0 && count - last < MORPH_MIN_NEW_MESSAGES) return;
    if (count < 2) return;
    this.enqueue(sessionId);
  }

  private backfillImported(): void {
    const candidates = this.store
      .listSessions()
      .filter(
        (s) =>
          s.source !== "pump" &&
          !s.titleCustom &&
          !s.parentSessionId &&
          this.store.getSetting(markerKey(s.id)) === null,
      )
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, BACKFILL_LIMIT);
    for (const s of candidates) this.enqueue(s.id);
  }

  private enqueue(sessionId: string): void {
    if (this.queued.has(sessionId)) return;
    this.queued.add(sessionId);
    this.queue.push(sessionId);
    void this.drain();
  }

  private messages(sessionId: string): Array<{ role: "user" | "assistant"; text: string }> {
    const out: Array<{ role: "user" | "assistant"; text: string }> = [];
    for (const ev of this.store.getEvents(sessionId)) {
      if (ev.type === "user_message" && typeof ev.payload.text === "string") {
        out.push({ role: "user", text: ev.payload.text });
      } else if (ev.type === "assistant_message" && typeof ev.payload.text === "string") {
        out.push({ role: "assistant", text: ev.payload.text });
      }
    }
    return out;
  }

  private messageCount(sessionId: string): number {
    return this.messages(sessionId).length;
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.queue.length > 0) {
        const id = this.queue.shift()!;
        this.queued.delete(id);
        await this.titleOne(id).catch(() => {});
        await new Promise((r) => setTimeout(r, 500));
      }
    } finally {
      this.draining = false;
    }
  }

  private async titleOne(sessionId: string): Promise<void> {
    const session = this.store.getSession(sessionId);
    if (!session || session.titleCustom || isInternalHelperPrompt(session.title)) return;
    const msgs = this.messages(sessionId);
    if (msgs.length === 0) return;
    const firstUser = msgs.find((m) => m.role === "user")?.text ?? "";
    if (isInternalHelperPrompt(firstUser)) return;
    const title = await this.generate(buildTitleTranscript(msgs));
    // Re-check: the user may have renamed it while the model was thinking
    const fresh = this.store.getSession(sessionId);
    if (!fresh || fresh.titleCustom) return;
    this.store.setSetting(markerKey(sessionId), String(msgs.length));
    if (!title || title === fresh.title) return;
    const updated = this.store.updateSession(sessionId, {
      title,
      updatedAt: fresh.updatedAt,
    });
    this.emitSession(updated);
  }
}

/** Default name for a chat: its first message (what new chats are named with). */
export function defaultTitleFromMessages(
  messages: Array<{ role: "user" | "assistant"; text: string }>,
): string {
  const first = messages.find((m) => m.role === "user")?.text ?? "";
  const cleaned = first.replace(/\s+/g, " ").trim().slice(0, 72);
  return cleaned || "New Session";
}
