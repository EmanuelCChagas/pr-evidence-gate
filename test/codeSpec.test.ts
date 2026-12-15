import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatSpecForAxis, parseCodeSpec } from '../src/codeSpec.js';

describe('parseCodeSpec', () => {
  it('parses limits, boolean gates, and path patterns from CODE.md', () => {
    const md = `
# Subscription Platform CODE.md

## Gate Settings

- maxChangedFiles: 8
- maxAddedLines: 300
- requireTestsForSrc: false
- requireEvidenceForUi: true
- forbidSelfApproval: true
- srcPathPrefixes: packages/api/src/, src/
- testPathPatterns: __tests__/, .spec.ts
- uiPathPatterns: apps/web/, .tsx
`;
    const spec = parseCodeSpec(md);
    assert.equal(spec.title, 'Subscription Platform CODE.md');
    assert.equal(spec.maxChangedFiles, 8);
    assert.equal(spec.maxAddedLines, 300);
    assert.equal(spec.requireTestsForSrc, false);
    assert.equal(spec.requireEvidenceForUi, true);
    assert.equal(spec.forbidSelfApproval, true);
    assert.deepEqual(spec.srcPathPrefixes, ['packages/api/src/', 'src/']);
    assert.deepEqual(spec.testPathPatterns, ['__tests__/', '.spec.ts']);
    assert.deepEqual(spec.uiPathPatterns, ['apps/web/', '.tsx']);
  });

  it('parses forbidden patterns including regex alternations and axis hints', () => {
    const md = `
## Forbidden Patterns

- [P0] NO_FLOAT_MONEY | /\\bparseFloat\\s*\\(.*(?:amount|price|total)/i | F02 | Store money in integer cents.
- [P1] NO_ALERT: /\\balert\\s*\\(/g — Do not call window.alert in production UI.
`;
    const spec = parseCodeSpec(md);
    assert.equal(spec.forbiddenPatterns.length, 2);

    const rule1 = spec.forbiddenPatterns[0]!;
    assert.equal(rule1.id, 'NO_FLOAT_MONEY');
    assert.equal(rule1.severity, 'P0');
    assert.equal(rule1.axis, 'F02_DATA_QUERY_SAFETY');
    assert.equal(rule1.message, 'Store money in integer cents.');
    assert.equal(
      new RegExp(rule1.pattern, rule1.flags).test('parseFloat(order.price)'),
      true
    );

    const rule2 = spec.forbiddenPatterns[1]!;
    assert.equal(rule2.id, 'NO_ALERT');
    assert.equal(rule2.flags, 'i'.replace('i', '')); // global 'g' stripped
    assert.equal(rule2.message, 'Do not call window.alert in production UI.');
  });

  it('extracts protected paths and axis-specific normative rules', () => {
    const md = `
## Protected Paths

- src/billing/ledger.ts
- db/migrations/

## F03_AUTH_SECURITY

- Enforce tenant_id scoping on every subscription query.
- Reject unsigned webhooks with HTTP 401.
`;
    const spec = parseCodeSpec(md);
    assert.deepEqual(spec.protectedPaths, [
      'src/billing/ledger.ts',
      'db/migrations/',
    ]);
    assert.equal(spec.axisRules.F03_AUTH_SECURITY.length, 2);
    const formatted = formatSpecForAxis(spec, 'F03_AUTH_SECURITY');
    assert.match(formatted, /Enforce tenant_id scoping/);
    assert.match(formatted, /src\/billing\/ledger\.ts/);
  });

  it('throws a clear error on malformed regexes inside Forbidden Patterns', () => {
    const md = `
## Forbidden Patterns

- [P0] BROKEN_REGEX | /[unterminated/ | Should fail parsing.
`;
    assert.throws(() => parseCodeSpec(md), /Invalid regex in CODE\.md/);
  });
});
