import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type {
  ArtifactKind,
  EvidenceArtifact,
  EvidenceVerificationResult,
  PlaywrightTestSummary,
  ReviewFinding,
} from './types.js';

function classifyArtifact(fileName: string): ArtifactKind | null {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.mp4') || lower.endsWith('.webm')) {
    return 'video';
  }
  if (lower.endsWith('.png')) {
    return 'screenshot';
  }
  if (lower === 'trace.zip' || lower.endsWith('-trace.zip')) {
    return 'trace';
  }
  if (lower === 'report.json') {
    return 'report';
  }
  return null;
}

async function collectArtifactPaths(rootDir: string): Promise<string[]> {
  const results: string[] = [];

  async function walk(currentDir: string): Promise<void> {
    const entries = await readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile() && classifyArtifact(entry.name) !== null) {
        results.push(fullPath);
      }
    }
  }

  await walk(rootDir);
  results.sort((a, b) => a.localeCompare(b));
  return results;
}

function sha256Buffer(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

interface PlaywrightJsonStats {
  expected?: unknown;
  unexpected?: unknown;
  skipped?: unknown;
  flaky?: unknown;
  duration?: unknown;
}

interface PlaywrightJsonTestResult {
  status?: unknown;
}

interface PlaywrightJsonSpecTest {
  status?: unknown;
  results?: PlaywrightJsonTestResult[];
}

interface PlaywrightJsonSpec {
  tests?: PlaywrightJsonSpecTest[];
}

interface PlaywrightJsonSuite {
  specs?: PlaywrightJsonSpec[];
  suites?: PlaywrightJsonSuite[];
}

interface PlaywrightJsonRoot {
  stats?: PlaywrightJsonStats;
  suites?: PlaywrightJsonSuite[];
}

function asNonNegativeInt(val: unknown): number | null {
  return typeof val === 'number' && Number.isFinite(val) && val >= 0
    ? Math.floor(val)
    : null;
}

function parsePlaywrightReport(
  rawJson: string,
  reportPath: string
): PlaywrightTestSummary {
  const parsed = JSON.parse(rawJson) as PlaywrightJsonRoot;

  if (parsed.stats && typeof parsed.stats === 'object') {
    const expected = asNonNegativeInt(parsed.stats.expected);
    const unexpected = asNonNegativeInt(parsed.stats.unexpected);
    const skipped = asNonNegativeInt(parsed.stats.skipped) ?? 0;
    const flaky = asNonNegativeInt(parsed.stats.flaky) ?? 0;
    const durationMs = asNonNegativeInt(parsed.stats.duration);

    if (expected !== null && unexpected !== null) {
      const total = expected + unexpected + skipped + flaky;
      return {
        total,
        passed: expected + flaky,
        failed: unexpected,
        skipped,
        flaky,
        durationMs,
        reportPath,
      };
    }
  }

  // Fallback: traverse suites[].specs[].tests[]
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let flaky = 0;

  function visitSuite(suite: PlaywrightJsonSuite): void {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        const status = typeof test.status === 'string' ? test.status : '';
        if (status === 'expected') {
          passed += 1;
        } else if (status === 'unexpected') {
          failed += 1;
        } else if (status === 'flaky') {
          flaky += 1;
          passed += 1;
        } else if (status === 'skipped') {
          skipped += 1;
        }
      }
    }
    for (const child of suite.suites ?? []) {
      visitSuite(child);
    }
  }

  for (const suite of parsed.suites ?? []) {
    visitSuite(suite);
  }

  return {
    total: passed + failed + skipped,
    passed,
    failed,
    skipped,
    flaky,
    durationMs: null,
    reportPath,
  };
}

export interface VerifyEvidenceOptions {
  uiChanged: boolean;
  requireEvidenceForUi: boolean;
}

/**
 * Scans a Playwright E2E artifacts directory, hashes all artifacts with SHA-256,
 * validates non-empty files and Playwright JSON test counts, and enforces UI evidence gates.
 */
export async function verifyPlaywrightEvidence(
  evidenceDir: string | undefined,
  options: VerifyEvidenceOptions
): Promise<EvidenceVerificationResult> {
  const required = options.uiChanged && options.requireEvidenceForUi;
  const findings: ReviewFinding[] = [];

  if (!evidenceDir) {
    if (required) {
      findings.push({
        id: 'EVIDENCE_MISSING_DIR',
        severity: 'P1',
        file: 'E2E_EVIDENCE',
        line: null,
        category: 'MISSING_E2E_EVIDENCE',
        title: 'UI changes require Playwright E2E evidence',
        message:
          'UI files changed in this PR and CODE.md sets requireEvidenceForUi=true, but no --evidence directory was provided.',
        suggestion:
          'Run Playwright E2E tests and pass --evidence <artifacts-dir> containing report.json, screenshots, videos, or trace.zip.',
        source: 'evidence-gate',
      });
    }

    return {
      checked: false,
      required,
      valid: !required,
      evidenceDir: null,
      artifacts: [],
      bundleSha256: null,
      testSummary: null,
      findings,
    };
  }

  let dirStat;
  try {
    dirStat = await stat(evidenceDir);
  } catch {
    dirStat = null;
  }

  if (!dirStat || !dirStat.isDirectory()) {
    findings.push({
      id: 'EVIDENCE_DIR_NOT_FOUND',
      severity: required ? 'P1' : 'P2',
      file: evidenceDir,
      line: null,
      category: 'INVALID_E2E_EVIDENCE',
      title: 'Playwright evidence directory does not exist',
      message: `Specified evidence path "${evidenceDir}" is not an accessible directory.`,
      suggestion: 'Verify the Playwright output directory path before running the gate.',
      source: 'evidence-gate',
    });

    return {
      checked: true,
      required,
      valid: !required,
      evidenceDir,
      artifacts: [],
      bundleSha256: null,
      testSummary: null,
      findings,
    };
  }

  const filePaths = await collectArtifactPaths(evidenceDir);
  const artifacts: EvidenceArtifact[] = [];
  let testSummary: PlaywrightTestSummary | null = null;

  for (const fullPath of filePaths) {
    const relativePath = path.relative(evidenceDir, fullPath).replace(/\\/g, '/');
    const kind = classifyArtifact(path.basename(fullPath));
    if (!kind) {
      continue;
    }

    const content = await readFile(fullPath);
    const sizeBytes = content.byteLength;
    const sha256 = sha256Buffer(content);
    const nonEmpty = sizeBytes > 0;

    artifacts.push({
      relativePath,
      kind,
      sizeBytes,
      sha256,
      nonEmpty,
    });

    if (!nonEmpty) {
      findings.push({
        id: `EVIDENCE_EMPTY_ARTIFACT:${relativePath}`,
        severity: 'P1',
        file: relativePath,
        line: null,
        category: 'CORRUPT_E2E_ARTIFACT',
        title: 'Empty Playwright evidence artifact (0 bytes)',
        message: `Artifact "${relativePath}" is 0 bytes and cannot serve as valid verification evidence.`,
        suggestion: 'Re-run Playwright and ensure traces/videos/reports flush completely.',
        source: 'evidence-gate',
      });
      continue;
    }

    if (kind === 'report' && testSummary === null) {
      try {
        testSummary = parsePlaywrightReport(content.toString('utf8'), relativePath);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        findings.push({
          id: `EVIDENCE_BAD_REPORT:${relativePath}`,
          severity: 'P1',
          file: relativePath,
          line: null,
          category: 'INVALID_E2E_REPORT',
          title: 'Malformed Playwright report.json',
          message: `Failed to parse "${relativePath}": ${msg}`,
          suggestion: 'Generate report.json using Playwright built-in JSON reporter.',
          source: 'evidence-gate',
        });
      }
    }
  }

  if (artifacts.length === 0 && required) {
    findings.push({
      id: 'EVIDENCE_NO_ARTIFACTS',
      severity: 'P1',
      file: evidenceDir,
      line: null,
      category: 'MISSING_E2E_EVIDENCE',
      title: 'No Playwright E2E artifacts found for UI change',
      message: `Evidence directory "${evidenceDir}" contains no .mp4, .webm, .png, trace.zip, or report.json files.`,
      suggestion: 'Configure Playwright to retain screenshots/videos/traces and JSON report.',
      source: 'evidence-gate',
    });
  }

  if (testSummary) {
    if (testSummary.failed > 0) {
      findings.push({
        id: 'EVIDENCE_TESTS_FAILED',
        severity: 'P0',
        file: testSummary.reportPath,
        line: null,
        category: 'E2E_TESTS_FAILED',
        title: 'Playwright E2E suite reported failures',
        message: `${testSummary.failed} of ${testSummary.total} Playwright test(s) failed.`,
        suggestion: 'Fix the failing E2E tests and regenerate fresh evidence.',
        source: 'evidence-gate',
      });
    } else if (testSummary.total === 0 && required) {
      findings.push({
        id: 'EVIDENCE_ZERO_TESTS',
        severity: 'P1',
        file: testSummary.reportPath,
        line: null,
        category: 'NO_E2E_TESTS_EXECUTED',
        title: 'Playwright report executed 0 tests',
        message: `Report "${testSummary.reportPath}" recorded 0 tests.`,
        suggestion: 'Ensure Playwright E2E specs match and execute against the changed UI.',
        source: 'evidence-gate',
      });
    }
  } else if (required && artifacts.length > 0) {
    findings.push({
      id: 'EVIDENCE_MISSING_REPORT_JSON',
      severity: 'P2',
      file: evidenceDir,
      line: null,
      category: 'MISSING_E2E_REPORT_JSON',
      title: 'Playwright report.json missing from evidence bundle',
      message:
        'Visual/trace artifacts were found, but report.json is missing so pass/fail test counts could not be verified.',
      suggestion: 'Enable Playwright JSON reporter to output report.json alongside media artifacts.',
      source: 'evidence-gate',
    });
  }

  const bundleSha256 =
    artifacts.length > 0
      ? sha256Buffer(
          Buffer.from(
            artifacts
              .map((a) => `${a.relativePath}:${a.sha256}:${a.sizeBytes}`)
              .join('\n'),
            'utf8'
          )
        )
      : null;

  const hasBlocking = findings.some((f) => f.severity === 'P0' || f.severity === 'P1');

  return {
    checked: true,
    required,
    valid: !hasBlocking,
    evidenceDir,
    artifacts,
    bundleSha256,
    testSummary,
    findings,
  };
}
