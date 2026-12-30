import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";
import { describeChatWait, waitForOtherChats } from "../chatWait.js";

// `ws` is a dependency of @pump/core; resolve it from there for the fake daemon.
const requireFromCore = createRequire(
  path.resolve(__dirname, "../../../core/package.json"),
);
const { WebSocketServer } = requireFromCore("ws") as typeof import("ws");

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  delete process.env.PUMP_HOME_DIR;
});

/** Fake daemon: answers sessions.otherChatsStatus from a script of replies. */
async function fakeDaemon(replies: Array<{ busy: string[] }>) {
  const calls: Array<Record<string, unknown>> = [];
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise<void>((r) => wss.once("listening", () => r()));
  const port = (wss.address() as { port: number }).port;
  let i = 0;
  wss.on("connection", (ws) => {
    ws.send(JSON.stringify({ event: "daemon.status", data: {} })); // broadcast noise
    ws.on("message", (raw) => {
      const msg = JSON.parse(String(raw)) as { id: string; params: Record<string, unknown> };
      calls.push(msg.params);
      const reply = replies[Math.min(i++, replies.length - 1)]!;
      ws.send(
        JSON.stringify({
          id: msg.id,
          ok: true,
          result: {
            busy: reply.busy.map((t) => ({ id: t, title: t, status: "running", projectName: "p" })),
            waiting: [],
          },
        }),
      );
    });
  });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "smp-wait-"));
  fs.writeFileSync(path.join(home, "daemon.json"), JSON.stringify({ port, token: "t" }));
  process.env.PUMP_HOME_DIR = home;
  cleanups.push(() => wss.close());
  return calls;
}

describe("waitForOtherChats", () => {
  it("returns done after other chats finish (two clear polls)", async () => {
    const calls = await fakeDaemon([{ busy: ["Fix login"] }, { busy: [] }, { busy: [] }]);
    const outcome = await waitForOtherChats({ sessionId: "me", maxWaitSeconds: 60 });
    expect(outcome.status).toBe("done");
    expect(outcome.finished).toEqual(["Fix login"]);
    expect(calls[0]).toMatchObject({ sessionId: "me", scope: "project", markWaiting: true });
    // Un-registers as waiting when done.
    expect(calls[calls.length - 1]).toMatchObject({ markWaiting: false });
    expect(describeChatWait(outcome, "project")).toContain("are done");
  }, 20_000);

  it("returns still_waiting at the time limit", async () => {
    await fakeDaemon([{ busy: ["Big refactor"] }]);
    const outcome = await waitForOtherChats({ sessionId: "me", scope: "all", maxWaitSeconds: 5 });
    expect(outcome.status).toBe("still_waiting");
    expect(outcome.busy.map((b) => b.title)).toEqual(["Big refactor"]);
    expect(describeChatWait(outcome, "all")).toContain("smp_wait_for_chats again");
  }, 20_000);

  it("reports an error when SMP isn't running", async () => {
    process.env.PUMP_HOME_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "smp-wait-none-"));
    const outcome = await waitForOtherChats({ sessionId: "me", maxWaitSeconds: 5 });
    expect(outcome.status).toBe("error");
  });
});
