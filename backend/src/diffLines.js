const MAX_DIFF_CHARS = 120_000;

/**
 * New-file line numbers GitHub will accept on a pull request review comment.
 * Includes added lines and unchanged context lines inside each hunk.
 */
function commentableLines(patch) {
  const lines = new Set();
  if (!patch) return lines;

  let newLine = 0;
  let inHunk = false;

  for (const raw of patch.split('\n')) {
    const hunk = raw.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      newLine = Number(hunk[1]);
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    if (raw.startsWith('\\')) continue;
    if (raw.startsWith('+')) {
      lines.add(newLine);
      newLine += 1;
    } else if (raw.startsWith('-')) {
      continue;
    } else {
      lines.add(newLine);
      newLine += 1;
    }
  }

  return lines;
}

function buildLineMap(files) {
  const map = new Map();
  for (const file of files || []) {
    if (!file?.filename) continue;
    map.set(file.filename, commentableLines(file.patch));
  }
  return map;
}

function formatDiff(files) {
  const body = (files || [])
    .map((file) => {
      const patch = file.patch
        ? file.patch
        : '[patch omitted by GitHub because this file is too large]';
      return `File: ${file.filename}\nStatus: ${file.status}\nChanges:\n${patch}\n---\n`;
    })
    .join('\n');

  if (body.length <= MAX_DIFF_CHARS) return body;
  return `${body.slice(0, MAX_DIFF_CHARS)}\n\n[Diff truncated to ${MAX_DIFF_CHARS} characters. Review only the portion above.]\n`;
}

function normalizeVerdict(verdict) {
  const value = String(verdict || '').toUpperCase();
  if (value === 'APPROVE' || value === 'REQUEST_CHANGES' || value === 'COMMENT') return value;
  return 'COMMENT';
}

function normalizeSeverity(severity) {
  const value = String(severity || '').toLowerCase();
  if (value === 'critical' || value === 'warning' || value === 'suggestion') return value;
  return 'suggestion';
}

function normalizeReview(parsed) {
  const issues = Array.isArray(parsed?.issues) ? parsed.issues : [];
  return {
    summary: typeof parsed?.summary === 'string' && parsed.summary.trim()
      ? parsed.summary.trim()
      : 'No summary returned.',
    verdict: normalizeVerdict(parsed?.verdict),
    issues: issues
      .filter((issue) => issue && typeof issue === 'object')
      .map((issue) => ({
        file: typeof issue.file === 'string' ? issue.file.trim() : '',
        line: Number.isFinite(Number(issue.line)) ? Number(issue.line) : 0,
        severity: normalizeSeverity(issue.severity),
        message: typeof issue.message === 'string' ? issue.message.trim() : '',
      }))
      .filter((issue) => issue.file && issue.message),
  };
}

function splitIssues(issues, lineMap) {
  const inline = [];
  const unmet = [];
  for (const issue of issues || []) {
    const allowed = lineMap?.get(issue.file);
    if (allowed && allowed.has(issue.line)) inline.push(issue);
    else unmet.push(issue);
  }
  return { inline, unmet };
}

module.exports = {
  MAX_DIFF_CHARS,
  commentableLines,
  buildLineMap,
  formatDiff,
  normalizeReview,
  splitIssues,
};
