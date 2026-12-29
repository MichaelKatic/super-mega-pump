import os from "node:os";
import * as pty from "node-pty";

/**
 * Antigravity only reports the subscription plan in its interactive `/quota`
 * screen (print-mode `/quota` and `agy usage --json` omit it), so we open agy in a
 * hidden pseudo-terminal, run `/quota`, and read the `PLAN` line.
 */

export interface AgyPlanInfo {
  /** e.g. "Google AI Ultra" */
  planName: string;
  /** True when agy says a higher tier of the same plan exists. */
  hasHigherTier: boolean;
}

const ESC = "\x1b";
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\x1b[()][0-9A-Za-z]/g;
const PLAN_LINE = /PLAN[ \t]+([^\r\n]+)/g;

/** Parses the rendered `/quota` screen text. */
export function parseAgyQuotaScreen(raw: string): AgyPlanInfo | null {
  const text = raw.replace(ANSI, "");
  // The TUI redraws incrementally, so use the last PLAN line and look for the
  // upgrade hint anywhere in the rendered stream.
  const matches = [...text.matchAll(PLAN_LINE)];
  const planName = matches.at(-1)?.[1]?.replace(/\s+/g, " ").trim();
  if (!planName) return null;
  return {
    planName,
    hasHigherTier: /upgrade to a higher/i.test(text.replace(/\s+/g, " ")),
  };
}

/**
 * Monthly US list prices rounded to whole dollars (checked Dec 2026). Google AI
 * Ultra has two tiers ($100 = 5x Pro usage, $200 = 20x); agy only names the plan
 * but says when a higher Ultra tier exists, which identifies the lower one.
 */
export function describeGooglePlan(info: AgyPlanInfo): {
  planName: string;
  monthlyCostUsd?: number;
} {
  const name = info.planName.toLowerCase();
  if (name.includes("ultra")) {
    return info.hasHigherTier
      ? { planName: "Google AI Ultra", monthlyCostUsd: 100 }
      : { planName: "Google AI Ultra (top tier)", monthlyCostUsd: 200 };
  }
  if (name.includes("pro")) return { planName: "Google AI Pro", monthlyCostUsd: 20 };
  if (name.includes("plus")) return { planName: "Google AI Plus", monthlyCostUsd: 5 };
  if (name.includes("free")) return { planName: "Google AI Free", monthlyCostUsd: 0 };
  return { planName: info.planName };
}

export async function detectAgyPlan(
  exe: string,
  timeoutMs = 30_000,
): Promise<AgyPlanInfo | null> {
  return new Promise((resolve) => {
    let buf = "";
    let done = false;
    let sentAt = 0;
    let proc: pty.IPty;
    try {
      proc = pty.spawn(exe, [], {
        name: "xterm-256color",
        cols: 140,
        rows: 60,
        cwd: os.tmpdir(),
        env: process.env as Record<string, string>,
        ...(process.platform === "win32" ? { useConptyDll: true } : {}),
      });
    } catch {
      resolve(null);
      return;
    }

    const started = Date.now();
    const finish = (result: AgyPlanInfo | null) => {
      if (done) return;
      done = true;
      clearInterval(timer);
      try {
        proc.write(ESC);
        proc.kill();
      } catch {
        // already gone
      }
      resolve(result);
    };

    proc.onData((d) => {
      buf += d;
      if (buf.length > 512 * 1024) buf = buf.slice(-256 * 1024);
    });
    proc.onExit(() => finish(parseAgyQuotaScreen(buf)));

    const sendQuota = () => {
      sentAt = Date.now();
      proc.write("/quota");
      setTimeout(() => !done && proc.write("\r"), 300);
    };

    let planSeenAt = 0;
    let requeried = false;
    const timer = setInterval(() => {
      const now = Date.now();
      const parsed = parseAgyQuotaScreen(buf);
      if (parsed) {
        // The PLAN line can render before the lines under it; wait until the quota
        // explanation below the plan block has drawn, or a short grace period.
        if (!planSeenAt) planSeenAt = now;
        const plain = buf.replace(ANSI, "");
        const tail = plain.slice(plain.lastIndexOf("PLAN"));
        if (!/Within each group/.test(tail) && now - planSeenAt < 2000) return;
        if (!parsed.hasHigherTier && !requeried) {
          // Asked before agy finished loading account details, the screen can omit
          // the upgrade hint. Close it and ask once more before trusting that.
          requeried = true;
          planSeenAt = 0;
          proc.write(ESC);
          buf = "";
          setTimeout(() => !done && sendQuota(), 1500);
          return;
        }
        finish(parsed);
        return;
      }
      if (now - started > timeoutMs) {
        finish(null);
        return;
      }
      // agy draws its input box before account details load; /quota sent too early
      // omits plan details, so give it a few seconds, then (re)send if no answer.
      const ready = buf.includes("─") && now - started > 5500;
      if (ready && (sentAt === 0 || now - sentAt > 8000)) sendQuota();
    }, 250);
  });
}
