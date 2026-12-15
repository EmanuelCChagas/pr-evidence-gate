import {
  AXIS_DEFINITIONS,
  HeuristicRuleReviewer,
  assertDistinctReviewerModel,
} from './axes.js';
import { parseCodeSpec } from './codeSpec.js';
import { parseUnifiedDiff } from './diffParser.js';
import { verifyPlaywrightEvidence } from './evidence.js';
import { runStaticChecks } from './staticChecks.js';
import type {
  AxisReviewOutput,
  ChangedFile,
  CodeSpec,
  ReviewAxisId,
  ReviewerProvider,
  ReviewFinding,
  ReviewResult,
  Severity,
  Verdict,
} from './types.js';

const SEVERITY_RANK: Record<Severity, number> = {
  P0: 0,
  P1: 1,
  P2: 2,
};

export interface OrchestrateReviewOptions {
  diffText?: string;
  files?: ChangedFile[];
  specMarkdown?: string;
  spec?: CodeSpec;
  evidenceDir?: string;
  provider?: ReviewerProvider;
  axisProviders?: Partial<Record<ReviewAxisId, ReviewerProvider>>;
  implementerModel?: string;
}

/**
 * Deduplicates findings by `file:line + category`, retaining the highest-severity entry.
 */
export function deduplicateFindings(findings: ReviewFinding[]): ReviewFinding[] {
  const byKey = new Map<string, ReviewFinding>();

  for (const finding of findings) {
    const key = `${finding.file}:${finding.line ?? 0}:${finding.category.toUpperCase()}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, finding);
      continue;
    }
    if (SEVERITY_RANK[finding.severity] < SEVERITY_RANK[existing.severity]) {
      byKey.set(key, finding);
    }
  }

  return Array.from(byKey.values()).sort((a, b) => {
    const sevDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (sevDiff !== 0) {
      return sevDiff;
    }
    const fileDiff = a.file.localeCompare(b.file);
    if (fileDiff !== 0) {
      return fileDiff;
    }
    return (a.line ?? 0) - (b.line ?? 0);
  });
}

export function computeVerdict(findings: ReviewFinding[]): Verdict {
  const hasBlocking = findings.some((f) => f.severity === 'P0' || f.severity === 'P1');
  return hasBlocking ? 'REQUEST_CHANGES' : 'APPROVE';
}

/**
 * Executes the full normative PR gate:
 * 1. Deterministic static preflight checks
 * 2. 4 parallel independent review axes (F01..F04)
 * 3. Playwright SHA-256 E2E evidence verification
 * 4. Deduplicated verdict aggregation
 */
export async function runPrReview(
  options: OrchestrateReviewOptions
): Promise<ReviewResult> {
  const spec =
    options.spec ?? parseCodeSpec(options.specMarkdown ?? '');
  const files =
    options.files ?? parseUnifiedDiff(options.diffText ?? '');
  const defaultProvider: ReviewerProvider =
    options.provider ?? new HeuristicRuleReviewer();

  // Enforce non-self-approval across all configured providers.
  assertDistinctReviewerModel(
    defaultProvider.modelId,
    options.implementerModel,
    spec.forbidSelfApproval
  );
  if (options.axisProviders) {
    for (const axisProvider of Object.values(options.axisProviders)) {
      if (axisProvider) {
        assertDistinctReviewerModel(
          axisProvider.modelId,
          options.implementerModel,
          spec.forbidSelfApproval
        );
      }
    }
  }

  const preflight = runStaticChecks(files, spec);

  const axisPromises = AXIS_DEFINITIONS.map((axisDef): Promise<AxisReviewOutput> => {
    const provider = options.axisProviders?.[axisDef.id] ?? defaultProvider;
    return provider.reviewAxis({
      axis: axisDef.id,
      axisTitle: axisDef.title,
      axisFocus: axisDef.focus,
      spec,
      files,
      preflight,
    });
  });

  const evidencePromise = verifyPlaywrightEvidence(options.evidenceDir, {
    uiChanged: preflight.metrics.uiFilesChanged.length > 0,
    requireEvidenceForUi: spec.requireEvidenceForUi,
  });

  const [axes, evidence] = await Promise.all([
    Promise.all(axisPromises),
    evidencePromise,
  ]);

  const rawFindings: ReviewFinding[] = [
    ...preflight.findings,
    ...axes.flatMap((a) => a.findings),
    ...evidence.findings,
  ];
  const findings = deduplicateFindings(rawFindings);
  const verdict = computeVerdict(findings);

  const p0Count = findings.filter((f) => f.severity === 'P0').length;
  const p1Count = findings.filter((f) => f.severity === 'P1').length;
  const p2Count = findings.filter((f) => f.severity === 'P2').length;

  return {
    verdict,
    specTitle: spec.title,
    provider: {
      name: defaultProvider.name,
      modelId: defaultProvider.modelId,
    },
    implementerModel: options.implementerModel,
    metrics: {
      ...preflight.metrics,
      totalFindings: findings.length,
      p0Count,
      p1Count,
      p2Count,
    },
    preflight,
    axes,
    evidence,
    findings,
    generatedAt: new Date().toISOString(),
  };
}
