import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { GitHubAccount } from "@pump/shared";

const execFileAsync = promisify(execFile);

/** Local `gh` accounts (all hosts), from `gh auth status --json hosts`. */
export async function listGitHubAccounts(): Promise<GitHubAccount[]> {
  let out = "";
  try {
    const r = await execFileAsync("gh", ["auth", "status", "--json", "hosts"], {
      timeout: 8000,
      windowsHide: true,
    });
    out = r.stdout;
  } catch (err) {
    // gh exits non-zero when any account has a bad token but still prints JSON.
    out = (err as { stdout?: string }).stdout ?? "";
  }
  if (!out.trim()) return [];
  try {
    const parsed = JSON.parse(out) as {
      hosts?: Record<string, Array<{ login: string; active: boolean; state?: string }>>;
    };
    const accounts: GitHubAccount[] = [];
    for (const [host, list] of Object.entries(parsed.hosts ?? {})) {
      for (const a of list) {
        accounts.push({ host, login: a.login, active: Boolean(a.active), valid: a.state === "success" });
      }
    }
    return accounts;
  } catch {
    return [];
  }
}

/** Makes `login` the active gh account. This is global to the machine's gh config. */
export async function switchGitHubAccount(host: string, login: string): Promise<void> {
  const known = await listGitHubAccounts();
  if (!known.some((a) => a.host === host && a.login === login)) {
    throw new Error(`Unknown GitHub account: ${login}`);
  }
  try {
    await execFileAsync("gh", ["auth", "switch", "--hostname", host, "--user", login], {
      timeout: 8000,
      windowsHide: true,
    });
  } catch (err) {
    const e = err as { stderr?: string; message?: string };
    throw new Error(`gh auth switch failed: ${e.stderr?.trim() || e.message}`);
  }
}
