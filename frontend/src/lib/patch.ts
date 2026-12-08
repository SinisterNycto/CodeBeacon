export type DiffLine = {
  kind: "hunk" | "add" | "del" | "context";
  text: string;
  oldLine: number | null;
  newLine: number | null;
};

/** Number the lines of a unified diff patch, as GitHub returns it per file. */
export function parsePatch(patch: string): DiffLine[] {
  const lines: DiffLine[] = [];
  let oldLine = 0;
  let newLine = 0;
  for (const raw of patch.split("\n")) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      lines.push({ kind: "hunk", text: raw, oldLine: null, newLine: null });
    } else if (raw.startsWith("+")) {
      lines.push({ kind: "add", text: raw.slice(1), oldLine: null, newLine: newLine++ });
    } else if (raw.startsWith("-")) {
      lines.push({ kind: "del", text: raw.slice(1), oldLine: oldLine++, newLine: null });
    } else if (raw.startsWith(" ")) {
      lines.push({ kind: "context", text: raw.slice(1), oldLine: oldLine++, newLine: newLine++ });
    }
    // Anything else is "\ No newline at end of file" or a trailing blank.
  }
  return lines;
}

/**
 * Put findings next to their lines. Only hunks that carry a finding are kept;
 * a finding whose line isn't in the diff is returned separately.
 */
export function placeFindings<T extends { line: number }>(lines: DiffLine[], findings: T[]) {
  const hunks: DiffLine[][] = [];
  for (const line of lines) {
    if (line.kind === "hunk" || hunks.length === 0) hunks.push([]);
    hunks[hunks.length - 1].push(line);
  }
  const shown = new Set(lines.map((line) => line.newLine));
  const byLine = new Map<number, T[]>();
  const unplaced: T[] = [];
  for (const finding of findings) {
    if (!shown.has(finding.line)) unplaced.push(finding);
    else byLine.set(finding.line, [...(byLine.get(finding.line) ?? []), finding]);
  }
  const kept = hunks.filter((hunk) => hunk.some((line) => line.newLine !== null && byLine.has(line.newLine)));
  return { hunks: kept, byLine, unplaced, hiddenHunks: hunks.length - kept.length };
}
