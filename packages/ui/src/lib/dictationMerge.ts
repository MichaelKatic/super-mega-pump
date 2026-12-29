/**
 * Word-level three-way merge, used to apply a newer transcript of a dictated segment to text the
 * user may already have edited. `base` is what dictation last wrote, `current` is what is in the
 * box now (with the user's edits), `next` is the new transcript. Changes the transcript made
 * to the words are applied; words the user added stay, words the user removed stay removed.
 */

const words = (t: string): string[] => t.trim().split(/\s+/).filter(Boolean);

/** Indexes of matching pairs (a[i] === b[j]) along a longest common subsequence. */
function lcsPairs(a: string[], b: string[]): Array<[number, number]> {
  const n = a.length;
  const m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const pairs: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      pairs.push([i, j]);
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) i++;
    else j++;
  }
  return pairs;
}

export function mergeEdits(base: string, current: string, next: string): string {
  if (current === base) return next;
  if (next === base) return current;
  const b = words(base);
  const c = words(current);
  const n = words(next);

  // Where each base word lives in the user's current text (-1 = the user removed or changed it).
  const inCurrent = new Array<number>(b.length).fill(-1);
  for (const [bi, ci] of lcsPairs(b, c)) inCurrent[bi] = ci;

  // What the new transcript changed relative to base, as hunks of removed/inserted words.
  const keep = lcsPairs(b, n);
  const removed = new Set<number>();
  const hunks: Array<{ at: number; insert: string[] }> = [];
  let bi = 0;
  let ni = 0;
  const flush = (bEnd: number, nEnd: number) => {
    for (let k = bi; k < bEnd; k++) removed.add(k);
    if (nEnd > ni) hunks.push({ at: bi, insert: n.slice(ni, nEnd) });
  };
  for (const [kb, kn] of keep) {
    flush(kb, kn);
    bi = kb + 1;
    ni = kn + 1;
  }
  flush(b.length, n.length);

  // Words dropped from the transcript are dropped from the current text (if still there).
  const drop = new Set<number>();
  for (const k of removed) if (inCurrent[k]! >= 0) drop.add(inCurrent[k]!);

  // Inserted words go after the nearest earlier base word that still exists in the current text.
  const insertAfter = new Map<number, string[]>(); // current index (or -1 = start) -> words
  for (const h of hunks) {
    let anchor = -1;
    for (let k = h.at - 1; k >= 0; k--) {
      if (inCurrent[k]! >= 0) {
        anchor = inCurrent[k]!;
        break;
      }
    }
    // A replacement lands where the first replaced word was, if the user left it in place.
    for (let k = h.at; k < b.length && removed.has(k); k++) {
      if (inCurrent[k]! >= 0) {
        anchor = inCurrent[k]! - 1;
        break;
      }
    }
    // The user may already have made the same fix: words matching what follows are not repeated.
    let skip = 0;
    while (skip < h.insert.length && c[anchor + 1 + skip] === h.insert[skip]) skip++;
    const rest = h.insert.slice(skip);
    if (rest.length === 0) continue;
    const at = anchor + skip;
    insertAfter.set(at, [...(insertAfter.get(at) ?? []), ...rest]);
  }

  const out: string[] = [...(insertAfter.get(-1) ?? [])];
  c.forEach((w, ci) => {
    if (!drop.has(ci)) out.push(w);
    out.push(...(insertAfter.get(ci) ?? []));
  });
  return out.join(" ");
}
