import test from 'node:test';
import assert from 'node:assert/strict';
import { selectFiles, skipReason } from './files.js';
import type { PullRequestFile } from '../types.js';

const file = (filename: string, extra: Partial<PullRequestFile> = {}): PullRequestFile => ({
  filename, status: 'modified', patch: '@@ -1 +1 @@\n-a\n+b', additions: 1, deletions: 1, ...extra,
});

test('skip reasons for built-in patterns', () => {
  const cases: Array<[string, string | null]> = [
    ['src/index.ts', null],
    ['README.md', null],
    ['package-lock.json', 'lockfile'],
    ['web/yarn.lock', 'lockfile'],
    ['pnpm-lock.yaml', 'lockfile'],
    ['bun.lockb', 'lockfile'],
    ['Cargo.lock', 'lockfile'],
    ['go.sum', 'lockfile'],
    ['poetry.lock', 'lockfile'],
    ['uv.lock', 'lockfile'],
    ['Pipfile.lock', 'lockfile'],
    ['Gemfile.lock', 'lockfile'],
    ['composer.lock', 'lockfile'],
    ['dist/app.js', 'generated'],
    ['packages/ui/build/index.js', 'generated'],
    ['public/vendor.min.js', 'generated'],
    ['styles/site.min.css', 'generated'],
    ['dist.ts', null],
    ['app.js.map', 'generated'],
    ['api/service.pb.go', 'generated'],
    ['proto/service_pb2.py', 'generated'],
    ['src/schema.generated.ts', 'generated'],
    ['src/__generated__/types.ts', 'generated'],
    ['src/__snapshots__/a.test.ts.snap', 'generated'],
    ['vendor/lib/x.go', 'vendored'],
    ['node_modules/left-pad/index.js', 'vendored'],
    ['third_party/zlib/zlib.c', 'vendored'],
    ['src/vendors.ts', null],
  ];
  for (const [path, reason] of cases) {
    assert.equal(skipReason(file(path), []), reason, path);
  }
});

test('removed files and files without a patch are skipped', () => {
  assert.equal(skipReason(file('src/a.ts', { status: 'removed' }), []), 'removed');
  assert.equal(skipReason(file('logo.png', { patch: undefined }), []), 'binary');
});

test('user ignore globs apply with ** semantics', () => {
  const ignore = ['docs/**', '**/*.sql', 'scripts/*.sh'];
  assert.equal(skipReason(file('docs/guide/intro.md'), ignore), 'ignored');
  assert.equal(skipReason(file('db/migrations/1/migration.sql'), ignore), 'ignored');
  assert.equal(skipReason(file('scripts/deploy.sh'), ignore), 'ignored');
  assert.equal(skipReason(file('scripts/ci/deploy.sh'), ignore), null);
  assert.equal(skipReason(file('src/docs.ts'), ignore), null);
});

test('selectFiles keeps the largest changes up to the cap and reports the rest', () => {
  const files = [
    file('small.ts', { additions: 1, deletions: 0 }),
    file('big.ts', { additions: 300, deletions: 20 }),
    file('package-lock.json', { additions: 5000 }),
    file('mid.ts', { additions: 30, deletions: 10 }),
  ];
  const result = selectFiles(files, { ignore: [], maxFiles: 2 });
  assert.deepEqual(result.review.map((f) => f.filename), ['big.ts', 'mid.ts']);
  assert.deepEqual(result.overCap, ['small.ts']);
  assert.deepEqual(result.skipped, [{ filename: 'package-lock.json', reason: 'lockfile' }]);
});
