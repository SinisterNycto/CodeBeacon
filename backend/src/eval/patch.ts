/**
 * Unified-diff helpers for building eval cases. Patches here are in the format
 * GitHub's API gives per file: hunks only, no `diff --git` / `---` / `+++` headers.
 */

const HUNK = /^@@ -(\d+)(,\d+)? \+(\d+)(,\d+)? @@(.*)$/;

interface Item {
  sign: '+' | '-' | ' ';
  text: string;
  /** A `\ No newline at end of file` line that belongs to this line. */
  marker?: string;
}

type Block = { header: string; items: Item[] } | { header: null; lines: string[] };

function parse(patch: string): Block[] {
  const blocks: Block[] = [];
  for (const raw of patch.split('\n')) {
    if (HUNK.test(raw)) {
      blocks.push({ header: raw, items: [] });
      continue;
    }
    const current = blocks[blocks.length - 1];
    if (!current || current.header === null) {
      // Anything before the first hunk is kept as it is.
      if (current?.header === null) current.lines.push(raw);
      else blocks.push({ header: null, lines: [raw] });
      continue;
    }
    if (raw.startsWith('\\')) {
      const last = current.items[current.items.length - 1];
      if (last) last.marker = raw;
      continue;
    }
    const sign = raw[0] === '+' || raw[0] === '-' ? raw[0] : ' ';
    current.items.push({ sign, text: raw.slice(1) });
  }
  return blocks;
}

function render(item: Item): string[] {
  return item.marker ? [item.sign + item.text, item.marker] : [item.sign + item.text];
}

/** Consecutive changed lines, with removals written before additions as git does. */
function normalizeRuns(items: Item[]): Item[] {
  const out: Item[] = [];
  let run: Item[] = [];
  const flush = () => {
    out.push(...run.filter((i) => i.sign === '-'), ...run.filter((i) => i.sign === '+'));
    run = [];
  };
  for (const item of items) {
    if (item.sign === ' ') {
      flush();
      out.push(item);
    } else {
      run.push(item);
    }
  }
  flush();
  return out;
}

/**
 * The patch that undoes `patch`: old and new sides swap. Reversing a bug fix
 * gives the change that puts the bug back, which is what the eval reviews.
 */
export function reversePatch(patch: string): string {
  const out: string[] = [];
  for (const block of parse(patch)) {
    if (block.header === null) {
      out.push(...block.lines);
      continue;
    }
    const [, oldStart, oldCount = '', newStart, newCount = '', rest] = block.header.match(HUNK)!;
    out.push(`@@ -${newStart}${newCount} +${oldStart}${oldCount} @@${rest}`);
    const swapped = block.items.map((i): Item => ({ ...i, sign: i.sign === '+' ? '-' : i.sign === '-' ? '+' : ' ' }));
    for (const item of normalizeRuns(swapped)) out.push(...render(item));
  }
  return out.join('\n');
}

/**
 * New-side line numbers a reviewer should point at in a buggy patch (a fix,
 * reversed): every added line, and for a run that only removes lines (code the
 * fix added, such as a missing check) the lines just before and after the gap.
 * Callers drop numbers outside the file (a gap at the very start or end).
 */
export function groundTruthLines(buggyPatch: string): number[] {
  const lines = new Set<number>();
  for (const block of parse(buggyPatch)) {
    if (block.header === null) continue;
    let next = Number(block.header.match(HUNK)![3]);
    let run: Item[] = [];
    let runStart = next;
    const flush = () => {
      if (run.length && !run.some((i) => i.sign === '+')) {
        lines.add(runStart - 1);
        lines.add(runStart);
      }
      run = [];
    };
    for (const item of block.items) {
      if (item.sign === ' ') {
        flush();
        next++;
        continue;
      }
      if (!run.length) runStart = next;
      run.push(item);
      if (item.sign === '+') lines.add(next++);
    }
    flush();
  }
  return [...lines].filter((n) => n >= 1).sort((a, b) => a - b);
}

/**
 * `content` with `patch` applied. Every context and removed line must match
 * the file where the hunk header says, or this throws: a patch that applies
 * loosely would build a control case from the wrong code.
 */
export function applyPatch(content: string, patch: string): string {
  const lines = content.split('\n');
  // `lines` ends with '' when the file ends with a newline.
  const endsWithNewline = lines.at(-1) === '';
  if (endsWithNewline) lines.pop();
  const out: string[] = [];
  let cursor = 0;
  let newEndsWithNewline = endsWithNewline;
  // A trailing newline would read as one more (empty) context line.
  for (const block of parse(patch.replace(/\n$/, ''))) {
    if (block.header === null) continue;
    const oldStart = Number(block.header.match(HUNK)![1]);
    // A hunk adding to an empty file says -0,0.
    const start = Math.max(oldStart - 1, 0);
    if (start < cursor) throw new Error(`patch does not apply: hunks overlap at line ${oldStart}`);
    out.push(...lines.slice(cursor, start));
    cursor = start;
    for (const item of block.items) {
      if (item.sign !== '+') {
        if (lines[cursor] !== item.text) throw new Error(`patch does not apply at line ${cursor + 1}`);
        cursor++;
      }
      if (item.sign !== '-') {
        out.push(item.text);
        newEndsWithNewline = !item.marker;
      } else if (cursor === lines.length && !item.marker) {
        newEndsWithNewline = true;
      }
    }
  }
  out.push(...lines.slice(cursor));
  if (cursor < lines.length) newEndsWithNewline = endsWithNewline;
  return out.join('\n') + (newEndsWithNewline ? '\n' : '');
}

/** Added plus removed lines. */
export function changedLineCount(patch: string): number {
  let count = 0;
  for (const block of parse(patch)) {
    if (block.header !== null) count += block.items.filter((i) => i.sign !== ' ').length;
  }
  return count;
}

/** Lines the patch removes (on the old side). */
export function removedLineCount(patch: string): number {
  let count = 0;
  for (const block of parse(patch)) {
    if (block.header !== null) count += block.items.filter((i) => i.sign === '-').length;
  }
  return count;
}

export interface FilePatch {
  filename: string;
  status: 'added' | 'removed' | 'modified';
  patch: string;
}

/** A multi-file `git diff` as per-file patches without headers. */
export function splitFilePatches(diff: string): FilePatch[] {
  const files: FilePatch[] = [];
  const sections = diff.split(/^diff --git /m).slice(1);
  for (const section of sections) {
    const lines = section.replace(/\n$/, '').split('\n');
    const header = lines[0].match(/^a\/(.+?) b\/(.+)$/);
    const minus = lines.find((l) => l.startsWith('--- '));
    const plus = lines.find((l) => l.startsWith('+++ '));
    const firstHunk = lines.findIndex((l) => HUNK.test(l));
    if (firstHunk === -1) continue; // mode change, rename without edits, binary
    const status = minus === '--- /dev/null' ? 'added' : plus === '+++ /dev/null' ? 'removed' : 'modified';
    const filename =
      status === 'removed'
        ? minus!.replace(/^--- a\//, '')
        : plus
          ? plus.replace(/^\+\+\+ b\//, '')
          : (header?.[2] ?? '');
    files.push({ filename, status, patch: lines.slice(firstHunk).join('\n') });
  }
  return files;
}
