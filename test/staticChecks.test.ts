import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createDefaultCodeSpec } from '../src/codeSpec.js';
import { parseUnifiedDiff } from '../src/diffParser.js';
import { runStaticChecks } from '../src/staticChecks.js';

describe('runStaticChecks', () => {
  it('flags oversized PRs exceeding maxChangedFiles or maxAddedLines', () => {
    const spec = createDefaultCodeSpec();
    spec.maxChangedFiles = 1;
    spec.maxAddedLines = 3;
    spec.requireTestsForSrc = false;

    const diff = [
      'diff --git a/src/a.ts b/src/a.ts',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1 +1,4 @@',
      ' export const a = 1;',
      '+export const b = 2;',
      '+export const c = 3;',
      '+export const d = 4;',
      'diff --git a/src/b.ts b/src/b.ts',
      '--- a/src/b.ts',
      '+++ b/src/b.ts',
      '@@ -1 +1,2 @@',
      ' export const x = 1;',
      '+export const y = 2;',
    ].join('\n');

    const result = runStaticChecks(parseUnifiedDiff(diff), spec);
    assert.equal(result.passed, false);
    const categories = result.findings.map((f) => f.category);
    assert.ok(categories.includes('OVERSIZED_PR'));
    assert.equal(
      result.findings.filter((f) => f.category === 'OVERSIZED_PR').length,
      2
    );
  });

  it('detects hardcoded AWS keys, private keys, and provider tokens', () => {
    const spec = createDefaultCodeSpec();
    spec.requireTestsForSrc = false;

    const diff = [
      'diff --git a/src/config.ts b/src/config.ts',
      '--- a/src/config.ts',
      '+++ b/src/config.ts',
      '@@ -1,1 +1,4 @@',
      ' export const region = "us-east-1";',
      '+export const awsKey = "AKIAIOSFODNN7EXAMPLE";',
      '+export const stripe = "sk_live_51NexampleToken12345678";',
      '+export const pem = "-----BEGIN RSA PRIVATE KEY-----";',
    ].join('\n');

    const result = runStaticChecks(parseUnifiedDiff(diff), spec);
    assert.equal(result.passed, false);
    const secretFindings = result.findings.filter(
      (f) => f.category === 'HARDCODED_SECRET'
    );
    assert.equal(secretFindings.length, 3);
    assert.ok(secretFindings.every((f) => f.severity === 'P0'));
    assert.deepEqual(
      secretFindings.map((f) => f.line),
      [2, 3, 4]
    );
  });

  it('detects raw SQL template interpolation and string concatenation', () => {
    const spec = createDefaultCodeSpec();
    spec.requireTestsForSrc = false;

    const diff = [
      'diff --git a/src/repo.ts b/src/repo.ts',
      '--- a/src/repo.ts',
      '+++ b/src/repo.ts',
      '@@ -1 +1,3 @@',
      ' export function findSub(db: any, id: string) {',
      '+  const q1 = `SELECT id, status FROM subscriptions WHERE id = \'${id}\'`;',
      '+  const q2 = "DELETE FROM invoices WHERE id = " + id;',
      ' }',
    ].join('\n');

    const result = runStaticChecks(parseUnifiedDiff(diff), spec);
    const sqli = result.findings.filter(
      (f) => f.category === 'RAW_SQL_INTERPOLATION'
    );
    assert.equal(sqli.length, 2);
    assert.deepEqual(
      sqli.map((f) => f.line),
      [2, 3]
    );
  });

  it('flags leftover console.log, debugger, and .only() while skipping comments', () => {
    const spec = createDefaultCodeSpec();
    const diff = [
      'diff --git a/src/service.ts b/src/service.ts',
      '--- a/src/service.ts',
      '+++ b/src/service.ts',
      '@@ -1 +1,4 @@',
      ' export function run() {',
      '+  // console.log("ignored comment");',
      '+  console.log("debug leak");',
      '+  debugger;',
      ' }',
      'diff --git a/test/service.test.ts b/test/service.test.ts',
      '--- a/test/service.test.ts',
      '+++ b/test/service.test.ts',
      '@@ -1 +1,2 @@',
      '+it.only("runs single test", () => {});',
    ].join('\n');

    const result = runStaticChecks(parseUnifiedDiff(diff), spec);
    const debugFindings = result.findings.filter(
      (f) => f.category === 'LEFTOVER_DEBUG'
    );
    assert.equal(debugFindings.length, 3);
    assert.deepEqual(
      debugFindings.map((f) => `${f.file}:${f.line}`),
      ['src/service.ts:3', 'src/service.ts:4', 'test/service.test.ts:1']
    );
  });

  it('requires test updates when src/ changes unless a test file is also modified', () => {
    const spec = createDefaultCodeSpec();
    const srcOnlyDiff = [
      'diff --git a/src/plans.ts b/src/plans.ts',
      '--- a/src/plans.ts',
      '+++ b/src/plans.ts',
      '@@ -1 +1,2 @@',
      ' export const PRO_PRICE = 2900;',
      '+export const TEAM_PRICE = 7900;',
    ].join('\n');

    const missingTests = runStaticChecks(parseUnifiedDiff(srcOnlyDiff), spec);
    assert.equal(missingTests.passed, false);
    assert.ok(missingTests.findings.some((f) => f.category === 'MISSING_TESTS'));

    const withTestsDiff = [
      srcOnlyDiff,
      'diff --git a/test/plans.test.ts b/test/plans.test.ts',
      '--- a/test/plans.test.ts',
      '+++ b/test/plans.test.ts',
      '@@ -1 +1,2 @@',
      '+assert.equal(TEAM_PRICE, 7900);',
    ].join('\n');

    const passing = runStaticChecks(parseUnifiedDiff(withTestsDiff), spec);
    assert.equal(passing.passed, true);
    assert.equal(passing.findings.length, 0);
  });
});
