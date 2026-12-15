import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatDiffForPrompt, parseUnifiedDiff } from '../src/diffParser.js';

describe('parseUnifiedDiff', () => {
  it('tracks exact target line numbers across multi-hunk modifications', () => {
    const diff = [
      'diff --git a/src/billing/invoice.ts b/src/billing/invoice.ts',
      'index 1111111..2222222 100644',
      '--- a/src/billing/invoice.ts',
      '+++ b/src/billing/invoice.ts',
      '@@ -10,4 +10,5 @@ export function calcTotal(cents: number) {',
      '   const tax = Math.round(cents * 0.1);',
      '-  return cents;',
      '+  const fee = 50;',
      '+  return cents + tax + fee;',
      ' }',
      '@@ -30,2 +31,3 @@ export function formatUsd(cents: number) {',
      '   const dollars = (cents / 100).toFixed(2);',
      '+  if (cents < 0) throw new Error("negative");',
      '   return `$${dollars}`;',
    ].join('\n');

    const files = parseUnifiedDiff(diff);
    assert.equal(files.length, 1);
    const file = files[0]!;
    assert.equal(file.path, 'src/billing/invoice.ts');
    assert.equal(file.status, 'modified');
    assert.equal(file.addedCount, 3);
    assert.equal(file.removedCount, 1);
    assert.equal(file.hunks.length, 2);

    const hunk1Lines = file.hunks[0]!.lines;
    assert.deepEqual(
      hunk1Lines.map((l) => ({
        type: l.type,
        old: l.oldLineNumber,
        new: l.newLineNumber,
      })),
      [
        { type: 'context', old: 10, new: 10 },
        { type: 'removed', old: 11, new: null },
        { type: 'added', old: null, new: 11 },
        { type: 'added', old: null, new: 12 },
        { type: 'context', old: 12, new: 13 },
      ]
    );

    const addedInHunk2 = file.hunks[1]!.lines.find((l) => l.type === 'added');
    assert.equal(addedInHunk2?.newLineNumber, 32);
  });

  it('recognizes added, deleted, renamed, and binary files', () => {
    const diff = [
      'diff --git a/src/new.ts b/src/new.ts',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/src/new.ts',
      '@@ -0,0 +1,2 @@',
      '+export const x = 1;',
      '+export const y = 2;',
      'diff --git a/src/old.ts b/src/old.ts',
      'deleted file mode 100644',
      '--- a/src/old.ts',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-export const legacy = true;',
      'diff --git a/src/a.ts b/src/b.ts',
      'similarity index 100%',
      'rename from src/a.ts',
      'rename to src/b.ts',
      'diff --git a/assets/logo.png b/assets/logo.png',
      'Binary files a/assets/logo.png and b/assets/logo.png differ',
    ].join('\n');

    const files = parseUnifiedDiff(diff);
    assert.equal(files.length, 4);
    assert.equal(files[0]!.status, 'added');
    assert.equal(files[0]!.path, 'src/new.ts');
    assert.equal(files[1]!.status, 'deleted');
    assert.equal(files[1]!.path, 'src/old.ts');
    assert.equal(files[2]!.status, 'renamed');
    assert.equal(files[2]!.oldPath, 'src/a.ts');
    assert.equal(files[2]!.newPath, 'src/b.ts');
    assert.equal(files[3]!.status, 'binary');
  });

  it('ignores no-newline markers without shifting subsequent line numbers', () => {
    const diff = [
      'diff --git a/src/env.ts b/src/env.ts',
      '--- a/src/env.ts',
      '+++ b/src/env.ts',
      '@@ -1,2 +1,2 @@',
      '-export const ENV = "dev";',
      '\\ No newline at end of file',
      '+export const ENV = "prod";',
      ' export const REGION = "us-east-1";',
    ].join('\n');

    const files = parseUnifiedDiff(diff);
    const lines = files[0]!.hunks[0]!.lines;
    assert.equal(lines.length, 3);
    assert.equal(lines[1]!.type, 'added');
    assert.equal(lines[1]!.newLineNumber, 1);
    assert.equal(lines[2]!.type, 'context');
    assert.equal(lines[2]!.newLineNumber, 2);
  });

  it('formats diff lines with [L<n>] tags and truncates oversized prompts', () => {
    const diff = [
      'diff --git a/src/one.ts b/src/one.ts',
      '--- a/src/one.ts',
      '+++ b/src/one.ts',
      '@@ -1 +1 @@',
      '-const a = 1;',
      '+const a = 2;',
      'diff --git a/src/two.ts b/src/two.ts',
      '--- a/src/two.ts',
      '+++ b/src/two.ts',
      '@@ -1 +1 @@',
      '-const b = 1;',
      '+const b = 2;',
    ].join('\n');

    const files = parseUnifiedDiff(diff);
    const full = formatDiffForPrompt(files);
    assert.match(full, /\+ \[L1\] const a = 2;/);
    const truncated = formatDiffForPrompt(files, 80);
    assert.match(truncated, /truncated remaining files/);
  });
});
