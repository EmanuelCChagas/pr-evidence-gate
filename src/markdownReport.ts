import type { ReviewResult } from './types.js';

function escapeCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Renders a GitHub Pull Request review Markdown report from a ReviewResult.
 */
export function renderMarkdownReport(result: ReviewResult): string {
  const verdictBadge =
    result.verdict === 'APPROVE'
      ? '![APPROVE](https://img.shields.io/badge/verdict-APPROVE-brightgreen)'
      : '![REQUEST_CHANGES](https://img.shields.io/badge/verdict-REQUEST_CHANGES-red)';

  const lines: string[] = [
    `# PR Evidence Gate Review — ${result.verdict}`,
    '',
    `${verdictBadge}`,
    '',
    `- **Specification:** ${result.specTitle}`,
    `- **Reviewer Provider:** \`${result.provider.name}\` (\`${result.provider.modelId}\`)`,
    ...(result.implementerModel
      ? [`- **Implementer Model:** \`${result.implementerModel}\` (non-self-approval verified)`]
      : []),
    `- **Diff Scope:** ${result.metrics.changedFiles} file(s) (+${result.metrics.addedLines}/-${result.metrics.removedLines})`,
    `- **Findings:** ${result.metrics.totalFindings} total (**P0:** ${result.metrics.p0Count}, **P1:** ${result.metrics.p1Count}, **P2:** ${result.metrics.p2Count})`,
    '',
    '## Axis Breakdown',
    '',
    '| Axis | Status | Findings | Reviewer | Summary |',
    '| --- | --- | --- | --- | --- |',
  ];

  const preflightBlocking = result.preflight.findings.some(
    (f) => f.severity === 'P0' || f.severity === 'P1'
  );
  lines.push(
    `| \`STATIC_PREFLIGHT\` | ${preflightBlocking ? 'FAIL' : 'PASS'} | ${result.preflight.findings.length} | \`static-preflight\` | Deterministic secret, SQLi, debug, scope & test gate |`
  );

  for (const axis of result.axes) {
    const blocking = axis.findings.some(
      (f) => f.severity === 'P0' || f.severity === 'P1'
    );
    const status = blocking ? 'FAIL' : axis.findings.length > 0 ? 'WARN' : 'PASS';
    lines.push(
      `| \`${axis.axis}\` | ${status} | ${axis.findings.length} | \`${escapeCell(axis.modelId)}\` | ${escapeCell(axis.summary)} |`
    );
  }

  lines.push(
    `| \`E2E_EVIDENCE_GATE\` | ${result.evidence.valid ? 'PASS' : 'FAIL'} | ${result.evidence.findings.length} | \`playwright-sha256\` | ${
      result.evidence.required
        ? 'UI files changed — Playwright E2E evidence required'
        : 'UI evidence optional for this diff'
    } |`
  );

  lines.push('', '## Findings (`file:line`)', '');

  if (result.findings.length === 0) {
    lines.push('No findings reported across preflight, normative axes, or evidence verification.');
  } else {
    lines.push('| Severity | Location | Category | Source | Details |');
    lines.push('| --- | --- | --- | --- | --- |');

    for (const f of result.findings) {
      const location = f.line !== null ? `\`${f.file}:${f.line}\`` : `\`${f.file}\``;
      const details = f.suggestion
        ? `**${escapeCell(f.title)}** — ${escapeCell(f.message)} _Suggestion: ${escapeCell(f.suggestion)}_`
        : `**${escapeCell(f.title)}** — ${escapeCell(f.message)}`;
      lines.push(
        `| **${f.severity}** | ${location} | \`${escapeCell(f.category)}\` | \`${f.source}\` | ${details} |`
      );
    }
  }

  lines.push('', '## Playwright E2E Evidence (SHA-256 Verified)', '');

  if (!result.evidence.checked) {
    lines.push(
      result.evidence.required
        ? 'Evidence verification **FAILED**: UI files changed, but no `--evidence` directory was supplied.'
        : 'No Playwright evidence directory provided (not required for non-UI changes).'
    );
  } else {
    if (result.evidence.testSummary) {
      const ts = result.evidence.testSummary;
      lines.push(
        `- **Test Summary (\`${ts.reportPath}\`):** ${ts.passed} passed, ${ts.failed} failed, ${ts.skipped} skipped, ${ts.flaky} flaky (total: ${ts.total})`
      );
    }
    if (result.evidence.bundleSha256) {
      lines.push(`- **Bundle Manifest SHA-256:** \`${result.evidence.bundleSha256}\``);
    }
    lines.push('');

    if (result.evidence.artifacts.length === 0) {
      lines.push('No Playwright artifacts (`.mp4`, `.webm`, `.png`, `trace.zip`, `report.json`) found.');
    } else {
      lines.push('| Artifact | Kind | Size | Status | SHA-256 |');
      lines.push('| --- | --- | --- | --- | --- |');
      for (const art of result.evidence.artifacts) {
        lines.push(
          `| \`${escapeCell(art.relativePath)}\` | ${art.kind} | ${formatBytes(art.sizeBytes)} | ${art.nonEmpty ? 'VALID' : 'EMPTY'} | \`${art.sha256}\` |`
        );
      }
    }
  }

  lines.push('', `---`, `_Generated at ${result.generatedAt}_`);
  return lines.join('\n');
}
