import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { verifyPlaywrightEvidence } from '../src/evidence.js';

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(tmpdir(), 'pr-evidence-gate-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('verifyPlaywrightEvidence', () => {
  it('computes SHA-256 digests and passes on valid Playwright artifacts', async () => {
    await withTempDir(async (dir) => {
      const subDir = path.join(dir, 'checkout-flow');
      await mkdir(subDir, { recursive: true });

      const pngBytes = Buffer.from('fake-png-binary-content');
      const webmBytes = Buffer.from('fake-webm-video-stream');
      const traceBytes = Buffer.from('PK\x03\x04trace-payload');
      const reportObj = {
        stats: { expected: 3, unexpected: 0, skipped: 0, flaky: 0, duration: 1420 },
      };

      await writeFile(path.join(subDir, 'checkout.png'), pngBytes);
      await writeFile(path.join(subDir, 'video.webm'), webmBytes);
      await writeFile(path.join(subDir, 'trace.zip'), traceBytes);
      await writeFile(path.join(dir, 'report.json'), JSON.stringify(reportObj));

      const result = await verifyPlaywrightEvidence(dir, {
        uiChanged: true,
        requireEvidenceForUi: true,
      });

      assert.equal(result.checked, true);
      assert.equal(result.valid, true);
      assert.equal(result.artifacts.length, 4);
      assert.ok(result.bundleSha256 && result.bundleSha256.length === 64);
      assert.deepEqual(result.testSummary, {
        total: 3,
        passed: 3,
        failed: 0,
        skipped: 0,
        flaky: 0,
        durationMs: 1420,
        reportPath: 'report.json',
      });

      const pngArtifact = result.artifacts.find((a) => a.kind === 'screenshot');
      assert.equal(
        pngArtifact?.sha256,
        createHash('sha256').update(pngBytes).digest('hex')
      );
    });
  });

  it('fails when UI files changed and no evidence directory was provided', async () => {
    const result = await verifyPlaywrightEvidence(undefined, {
      uiChanged: true,
      requireEvidenceForUi: true,
    });

    assert.equal(result.checked, false);
    assert.equal(result.required, true);
    assert.equal(result.valid, false);
    assert.equal(result.findings[0]?.category, 'MISSING_E2E_EVIDENCE');
    assert.equal(result.findings[0]?.severity, 'P1');
  });

  it('fails when any artifact in the evidence bundle is 0 bytes', async () => {
    await withTempDir(async (dir) => {
      await writeFile(path.join(dir, 'empty.mp4'), Buffer.alloc(0));
      await writeFile(
        path.join(dir, 'report.json'),
        JSON.stringify({ stats: { expected: 1, unexpected: 0 } })
      );

      const result = await verifyPlaywrightEvidence(dir, {
        uiChanged: true,
        requireEvidenceForUi: true,
      });

      assert.equal(result.valid, false);
      assert.ok(
        result.findings.some((f) => f.category === 'CORRUPT_E2E_ARTIFACT')
      );
    });
  });

  it('fails with P0 when Playwright report.json records test failures', async () => {
    await withTempDir(async (dir) => {
      await writeFile(path.join(dir, 'failure.png'), Buffer.from('png-data'));
      await writeFile(
        path.join(dir, 'report.json'),
        JSON.stringify({ stats: { expected: 2, unexpected: 1, skipped: 0 } })
      );

      const result = await verifyPlaywrightEvidence(dir, {
        uiChanged: true,
        requireEvidenceForUi: true,
      });

      assert.equal(result.valid, false);
      const failure = result.findings.find(
        (f) => f.category === 'E2E_TESTS_FAILED'
      );
      assert.equal(failure?.severity, 'P0');
    });
  });

  it('falls back to nested suites[].specs[].tests[] when stats block is absent', async () => {
    await withTempDir(async (dir) => {
      const report = {
        suites: [
          {
            suites: [
              {
                specs: [
                  { tests: [{ status: 'expected' }, { status: 'flaky' }] },
                ],
              },
            ],
          },
        ],
      };
      await writeFile(path.join(dir, 'report.json'), JSON.stringify(report));

      const result = await verifyPlaywrightEvidence(dir, {
        uiChanged: true,
        requireEvidenceForUi: true,
      });

      assert.equal(result.valid, true);
      assert.equal(result.testSummary?.total, 2);
      assert.equal(result.testSummary?.passed, 2);
      assert.equal(result.testSummary?.flaky, 1);
      assert.equal(result.testSummary?.failed, 0);
    });
  });
});
