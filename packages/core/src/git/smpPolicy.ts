/**
 * Contribution policy for the Super Mega Pump source repo.
 *
 * Anyone who is not a maintainer may only contribute to the upstream SMP repo
 * through pull requests (from a fork); direct pushes to the upstream default
 * branch and PR merges are refused. This is a client-side guard: the real
 * enforcement is GitHub branch protection on the upstream repo.
 */

export const SMP_UPSTREAM = "MichaelKatic/super-mega-pump";

/** GitHub logins allowed to push/merge directly. Extend with PUMP_MAINTAINERS (comma separated). */
const DEFAULT_MAINTAINERS = ["michaelkatic", "mkaticags"];

/** "https://github.com/o/r.git" | "git@github.com:o/r.git" -> "o/r" */
export function parseGithubSlug(url: string): string | null {
  const m = url.trim().match(/github\.com[:/]+([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i);
  return m ? `${m[1]}/${m[2]}` : null;
}

export function isSmpUpstream(slug: string | null): boolean {
  return slug?.toLowerCase() === SMP_UPSTREAM.toLowerCase();
}

export function isMaintainer(
  login: string | null,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!login) return false;
  const extra = (env.PUMP_MAINTAINERS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return [...DEFAULT_MAINTAINERS, ...extra].includes(login.toLowerCase());
}
