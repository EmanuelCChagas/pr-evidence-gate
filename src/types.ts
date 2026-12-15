/**
 * Severity levels for pull request review findings.
 * - P0: Critical / merge-blocking security, data-loss, or hard-invariant violation.
 * - P1: High / merge-blocking correctness, missing test/evidence gate, or architectural defect.
 * - P2: Advisory / non-blocking maintainability or polish note.
 */
export type Severity = 'P0' | 'P1' | 'P2';

/**
 * The four orthogonal normative review axes.
 */
export type ReviewAxisId =
  | 'F01_REQUIREMENTS_SCOPE'
  | 'F02_DATA_QUERY_SAFETY'
  | 'F03_AUTH_SECURITY'
  | 'F04_ARCHITECTURE_INVARIANTS';

export type Verdict = 'APPROVE' | 'REQUEST_CHANGES';

export type FindingSource = 'static-preflight' | 'evidence-gate' | ReviewAxisId;

export interface ForbiddenPatternRule {
  id: string;
  pattern: string;
  flags: string;
  severity: Severity;
  message: string;
  axis?: ReviewAxisId;
  fileGlob?: string;
}

export interface AxisDirective {
  axis: ReviewAxisId;
  rules: string[];
}

export interface CodeSpec {
  title: string;
  maxChangedFiles: number;
  maxAddedLines: number;
  requireTestsForSrc: boolean;
  requireEvidenceForUi: boolean;
  forbidSelfApproval: boolean;
  srcPathPrefixes: string[];
  testPathPatterns: string[];
  uiPathPatterns: string[];
  protectedPaths: string[];
  forbiddenPatterns: ForbiddenPatternRule[];
  axisRules: Record<ReviewAxisId, string[]>;
  generalInvariants: string[];
}

export type DiffLineType = 'context' | 'added' | 'removed';

export interface DiffLine {
  type: DiffLineType;
  content: string;
  oldLineNumber: number | null;
  newLineNumber: number | null;
}

export interface DiffHunk {
  header: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: DiffLine[];
}

export type FileChangeStatus = 'added' | 'deleted' | 'modified' | 'renamed' | 'binary';

export interface ChangedFile {
  oldPath: string;
  newPath: string;
  /** Canonical path used for reporting (newPath for non-deleted files, oldPath for deleted). */
  path: string;
  status: FileChangeStatus;
  hunks: DiffHunk[];
  addedCount: number;
  removedCount: number;
}

export interface ReviewFinding {
  id: string;
  severity: Severity;
  file: string;
  line: number | null;
  category: string;
  title: string;
  message: string;
  suggestion?: string;
  source: FindingSource;
}

export interface StaticPreflightResult {
  passed: boolean;
  findings: ReviewFinding[];
  metrics: {
    changedFiles: number;
    addedLines: number;
    removedLines: number;
    srcFilesChanged: string[];
    testFilesChanged: string[];
    uiFilesChanged: string[];
  };
}

export interface AxisReviewInput {
  axis: ReviewAxisId;
  axisTitle: string;
  axisFocus: string;
  spec: CodeSpec;
  files: ChangedFile[];
  preflight: StaticPreflightResult;
}

export interface AxisReviewOutput {
  axis: ReviewAxisId;
  reviewerName: string;
  modelId: string;
  summary: string;
  findings: ReviewFinding[];
  durationMs: number;
}

export interface ReviewerProvider {
  readonly name: string;
  readonly modelId: string;
  reviewAxis(input: AxisReviewInput): Promise<AxisReviewOutput>;
}

export type ArtifactKind = 'video' | 'screenshot' | 'trace' | 'report';

export interface EvidenceArtifact {
  relativePath: string;
  kind: ArtifactKind;
  sizeBytes: number;
  sha256: string;
  nonEmpty: boolean;
}

export interface PlaywrightTestSummary {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  flaky: number;
  durationMs: number | null;
  reportPath: string;
}

export interface EvidenceVerificationResult {
  checked: boolean;
  required: boolean;
  valid: boolean;
  evidenceDir: string | null;
  artifacts: EvidenceArtifact[];
  bundleSha256: string | null;
  testSummary: PlaywrightTestSummary | null;
  findings: ReviewFinding[];
}

export interface ReviewResult {
  verdict: Verdict;
  specTitle: string;
  provider: {
    name: string;
    modelId: string;
  };
  implementerModel?: string;
  metrics: StaticPreflightResult['metrics'] & {
    totalFindings: number;
    p0Count: number;
    p1Count: number;
    p2Count: number;
  };
  preflight: StaticPreflightResult;
  axes: AxisReviewOutput[];
  evidence: EvidenceVerificationResult;
  findings: ReviewFinding[];
  generatedAt: string;
}
