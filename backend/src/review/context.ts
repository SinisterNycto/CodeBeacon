const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;
const WIDTH = 5;

interface PatchLine {
  kind: 'hunk' | 'add' | 'context' | 'remove';
  text: string;
  /** New-file line number; absent for removed lines and hunk headers. */
  line?: number;
}

function parsePatch(patch: string): PatchLine[] {
  const out: PatchLine[] = [];
  let next = 0;
  let inHunk = false;
  for (const raw of patch.split('\n')) {
    const hunk = raw.match(HUNK);
    if (hunk) {
      next = Number(hunk[1]);
      inHunk = true;
      out.push({ kind: 'hunk', text: raw });
      continue;
    }
    if (!inHunk || raw.startsWith('\\')) continue;
    if (raw.startsWith('-')) out.push({ kind: 'remove', text: raw.slice(1) });
    else if (raw.startsWith('+')) out.push({ kind: 'add', text: raw.slice(1), line: next++ });
    else out.push({ kind: 'context', text: raw.slice(1), line: next++ });
  }
  return out;
}

/**
 * The patch with each line's new-file number on the left, so the model can
 * cite line numbers GitHub accepts instead of counting from hunk headers.
 */
export function numberPatch(patch: string): string {
  return parsePatch(patch).map((l) => {
    if (l.kind === 'hunk') return l.text;
    const num = l.line === undefined ? ' '.repeat(WIDTH) : String(l.line).padStart(WIDTH);
    const mark = l.kind === 'add' ? '+' : l.kind === 'remove' ? '-' : ' ';
    return `${num} ${mark} ${l.text}`;
  }).join('\n');
}

/** New-file line -> text, for added and context lines in the patch. */
export function patchLineText(patch: string): Map<number, string> {
  const map = new Map<number, string>();
  for (const l of parsePatch(patch)) if (l.line !== undefined) map.set(l.line, l.text);
  return map;
}

/** The new-file span [first, last] each hunk covers. */
export function hunkRanges(patch: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  for (const raw of patch.split('\n')) {
    const hunk = raw.match(HUNK);
    if (!hunk) continue;
    const start = Number(hunk[1]);
    const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
    ranges.push([start, start + Math.max(count, 1) - 1]);
  }
  return ranges;
}

export interface ExcerptOptions {
  /** Lines of context on each side of a hunk. */
  radius?: number;
  /** Files with fewer lines than this are sent whole. */
  wholeFileUnder?: number;
  maxChars?: number;
}

/**
 * Numbered lines of the head version around the changed ranges: the whole
 * file when it's short, otherwise merged windows. A hunk alone often hides
 * what a change breaks (the caller, the lock, the early return above it).
 */
export function contextExcerpt(
  content: string,
  ranges: Array<[number, number]>,
  { radius = 25, wholeFileUnder = 400, maxChars = 60_000 }: ExcerptOptions = {},
): string {
  const lines = content.split('\n');
  const width = String(lines.length).length;
  const fmt = (n: number) => `${String(n).padStart(width)} | ${lines[n - 1]}`;

  let windows: Array<[number, number]> = [];
  // A short file goes whole, unless that would blow the size cap: then the
  // windows below, so truncation never cuts off the change itself.
  if (lines.length < wholeFileUnder && content.length + lines.length * (width + 3) <= maxChars) {
    windows = [[1, lines.length]];
  } else {
    const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
    for (const [start, end] of sorted) {
      const from = Math.max(1, start - radius);
      const to = Math.min(lines.length, end + radius);
      const last = windows.at(-1);
      if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to);
      else windows.push([from, to]);
    }
  }

  const parts: string[] = [];
  for (const [from, to] of windows) {
    const block: string[] = [];
    for (let n = from; n <= to; n += 1) block.push(fmt(n));
    parts.push(block.join('\n'));
  }
  const text = parts.join('\n...\n');
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n[context truncated]`;
}
