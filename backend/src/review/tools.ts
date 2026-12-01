/**
 * The read-only tools the verifier may call, against the repository at the
 * head commit. No shell and no regular expressions come from the model, and
 * only listed paths can be read. Results are sorted so the same call always
 * gives the same text (the eval's response cache depends on that).
 */

export interface RepoSnapshot {
  /** Repository-relative paths of the readable text files. */
  listFiles(): Promise<string[]>;
  readFile(path: string): Promise<string | null>;
}

export const TOOL_NAMES = ['read_file', 'search_code', 'find_references'] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

export interface ToolCall {
  name: ToolName;
  /** A path, a search string or a symbol, depending on the tool. */
  argument: string;
  /** read_file only. */
  startLine?: number;
}

export const MAX_TOOL_CHARS = 4000;
const MAX_LINE_CHARS = 200;
const TRUNCATED = '[truncated]';

export function memorySnapshot(files: Record<string, string>): RepoSnapshot {
  const map = new Map(Object.entries(files));
  return {
    listFiles: async () => [...map.keys()].sort(),
    readFile: async (path) => map.get(path) ?? null,
  };
}

/** `base` with the given files replaced or added. */
export function overlaySnapshot(base: RepoSnapshot, files: Record<string, string>): RepoSnapshot {
  const over = new Map(Object.entries(files));
  return {
    listFiles: async () => [...new Set([...(await base.listFiles()), ...over.keys()])].sort(),
    readFile: async (path) => over.get(path) ?? base.readFile(path),
  };
}

function clip(line: string): string {
  return line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}…` : line;
}

/** As many whole lines as fit, with a note when some don't. */
function capped(lines: string[], note: string): string {
  const all = lines.join('\n');
  if (all.length <= MAX_TOOL_CHARS) return all;
  const room = MAX_TOOL_CHARS - note.length - 1;
  return `${all.slice(0, all.lastIndexOf('\n', room))}\n${note}`;
}

async function readFileTool(repo: RepoSnapshot, path: string, startLine: number): Promise<string> {
  const content = (await repo.listFiles()).includes(path) ? await repo.readFile(path) : null;
  if (content === null) return `no such file: ${path}`;
  const lines = content.replace(/\n$/, '').split('\n');
  const from = Math.min(Math.max(1, Math.trunc(startLine) || 1), lines.length);
  const width = String(lines.length).length;
  const numbered = lines.slice(from - 1).map((text, i) => `${String(from + i).padStart(width)} | ${clip(text)}`);
  return capped(
    [`${path} (${lines.length} lines)`, ...numbered],
    `${TRUNCATED} call read_file with a higher start_line for more`,
  );
}

async function searchTool(repo: RepoSnapshot, matches: (line: string) => boolean): Promise<string> {
  const hits: string[] = [];
  let size = 0;
  for (const path of await repo.listFiles()) {
    const content = await repo.readFile(path);
    if (content === null) continue;
    for (const [index, line] of content.split('\n').entries()) {
      if (!matches(line)) continue;
      const hit = `${path}:${index + 1}: ${clip(line.trim())}`;
      hits.push(hit);
      size += hit.length + 1;
    }
    // Enough to fill the result; no need to read the rest of the repository.
    if (size > MAX_TOOL_CHARS) break;
  }
  return hits.length ? capped(hits, `${TRUNCATED} more matches; search for something narrower`) : 'no matches';
}

export async function runTool(repo: RepoSnapshot, { name, argument, startLine = 1 }: ToolCall): Promise<string> {
  const value = argument.trim();
  if (!value) return `${name}: empty argument`;
  if (name === 'read_file') return readFileTool(repo, value, startLine);
  if (name === 'search_code') return searchTool(repo, (line) => line.includes(value));
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const symbol = new RegExp(`(?<![\\w$])${escaped}(?![\\w$])`);
  return searchTool(repo, (line) => symbol.test(line));
}
