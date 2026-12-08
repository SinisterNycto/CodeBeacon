import picomatch from 'picomatch';
import type { PullRequestFile } from '../types.js';

export type SkipReason = 'removed' | 'binary' | 'lockfile' | 'generated' | 'vendored' | 'ignored';

// Matched against the file's basename.
const LOCKFILES = new Set([
  'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'bun.lock',
  'Cargo.lock', 'go.sum', 'poetry.lock', 'uv.lock', 'Pipfile.lock', 'pdm.lock',
  'Gemfile.lock', 'composer.lock', 'mix.lock', 'pubspec.lock', 'Podfile.lock', 'flake.lock',
]);

const GENERATED = [
  '**/dist/**', '**/build/**', '**/out/**', '**/.next/**', '**/coverage/**',
  '**/*.min.js', '**/*.min.css', '**/*.map', '**/*.snap',
  '**/*.pb.go', '**/*_pb2.py', '**/*_pb2_grpc.py', '**/*.pb.ts',
  '**/*.generated.*', '**/*.g.dart', '**/__generated__/**', '**/__snapshots__/**',
];

const VENDORED = ['**/vendor/**', '**/node_modules/**', '**/third_party/**', '**/bower_components/**'];

const matchOptions = { dot: true };
const isGenerated = picomatch(GENERATED, matchOptions);
const isVendored = picomatch(VENDORED, matchOptions);

const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/**
 * Why a changed file is not worth sending to the model, or null to review it.
 * Built-in rules first, then the repo's own ignore globs.
 */
export function skipReason(file: PullRequestFile, ignore: string[]): SkipReason | null {
  if (file.status === 'removed') return 'removed';
  if (LOCKFILES.has(basename(file.filename))) return 'lockfile';
  if (isVendored(file.filename)) return 'vendored';
  if (isGenerated(file.filename)) return 'generated';
  if (ignore.length && picomatch(ignore, matchOptions)(file.filename)) return 'ignored';
  if (!file.patch) return 'binary';
  return null;
}

export interface FileSelection {
  review: PullRequestFile[];
  skipped: Array<{ filename: string; reason: SkipReason }>;
  /** Reviewable, but past `maxFiles`. */
  overCap: string[];
}

/**
 * Drop files that shouldn't be reviewed, then keep the `maxFiles` largest
 * changes. Big PRs get their most substantial files reviewed instead of
 * whichever came first.
 */
export function selectFiles(files: PullRequestFile[], { ignore, maxFiles }: { ignore: string[]; maxFiles: number }): FileSelection {
  const skipped: FileSelection['skipped'] = [];
  const reviewable: PullRequestFile[] = [];
  for (const file of files) {
    const reason = skipReason(file, ignore);
    if (reason) skipped.push({ filename: file.filename, reason });
    else reviewable.push(file);
  }
  const size = (f: PullRequestFile) => (f.additions ?? 0) + (f.deletions ?? 0);
  const ranked = [...reviewable].sort((a, b) => size(b) - size(a));
  return {
    review: ranked.slice(0, maxFiles),
    skipped,
    overCap: ranked.slice(maxFiles).map((f) => f.filename),
  };
}
