import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';
import { runCli } from '../src/cli.js';
import type { ReviewResult } from '../src/types.js';

const ROOT = process.cwd();
const EXAMPLE_DIFF = path.join(ROOT, 'examples', 'unsafe-checkout.diff');
const EXAMPLE_SPEC = path.join(ROOT, 'examples', 'CODE.md');

describe('CLI execution', () => {
  it('renders a markdown report for examples/unsafe-checkout.diff and returns 0 without --enforce', async () => {
    const out: string[] = [];
    const err: string[] = [];

    const code = await runCli(
      ['review', '--diff', EXAMPLE_DIFF, '--spec', EXAMPLE_SPEC],
      {
        stdout: (s) => out.push(s),
        stderr: (s) => err.push(s),
      }
    );

    assert.equal(code, 0);
    assert.equal(err.length, 0);
    const markdown = out.join('\n');
    assert.match(markdown, /PR Evidence Gate Review — REQUEST_CHANGES/);
    assert.match(markdown, /HARDCODED_SECRET/);
    assert.match(markdown, /RAW_SQL_INTERPOLATION/);
    assert.match(markdown, /CODE_SPEC_NO_FLOAT_MONEY/);
    assert.match(markdown, /MISSING_E2E_EVIDENCE/);
  });

  it('exits with code 1 when --enforce is passed and verdict is REQUEST_CHANGES', async () => {
    const out: string[] = [];
    const code = await runCli(
      ['review', '--diff', EXAMPLE_DIFF, '--spec', EXAMPLE_SPEC, '--enforce'],
      {
        stdout: (s) => out.push(s),
        stderr: () => {},
      }
    );

    assert.equal(code, 1);
    assert.match(out.join('\n'), /REQUEST_CHANGES/);
  });

  it('outputs valid structured JSON under --format json', async () => {
    const out: string[] = [];
    const code = await runCli(
      [
        'review',
        '--diff',
        EXAMPLE_DIFF,
        '--spec',
        EXAMPLE_SPEC,
        '--format',
        'json',
        '--provider',
        'heuristic',
      ],
      {
        stdout: (s) => out.push(s),
        stderr: () => {},
      }
    );

    assert.equal(code, 0);
    const parsed = JSON.parse(out.join('\n')) as ReviewResult;
    assert.equal(parsed.verdict, 'REQUEST_CHANGES');
    assert.equal(parsed.axes.length, 4);
    assert.ok(parsed.metrics.p0Count >= 3);
    assert.equal(parsed.evidence.required, true);
    assert.equal(parsed.evidence.valid, false);
  });

  it('returns exit code 2 on missing required CLI arguments', async () => {
    const err: string[] = [];
    const code = await runCli(['review', '--diff', EXAMPLE_DIFF], {
      stdout: () => {},
      stderr: (s) => err.push(s),
    });

    assert.equal(code, 2);
    assert.match(err.join('\n'), /Missing required option --spec/);
  });
});
