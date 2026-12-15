import { formatSpecForAxis } from './codeSpec.js';
import { formatDiffForPrompt } from './diffParser.js';
import { isTestFile } from './staticChecks.js';
import type {
  AxisReviewInput,
  AxisReviewOutput,
  ChangedFile,
  CodeSpec,
  ForbiddenPatternRule,
  ReviewAxisId,
  ReviewerProvider,
  ReviewFinding,
  Severity,
} from './types.js';

export interface AxisDefinition {
  id: ReviewAxisId;
  title: string;
  focus: string;
}

export const AXIS_DEFINITIONS: readonly AxisDefinition[] = [
  {
    id: 'F01_REQUIREMENTS_SCOPE',
    title: 'Requirements, Scope & Test Coverage',
    focus:
      'Verify PR scope matches CODE.md limits, protected paths are guarded, new behavior has tests, and no incomplete stubs/TODOs slip in.',
  },
  {
    id: 'F02_DATA_QUERY_SAFETY',
    title: 'Data Integrity & Query Safety',
    focus:
      'Verify parameterized SQL queries, input validation at boundaries, safe JSON parsing, idempotency/transaction safety, and bounded selects.',
  },
  {
    id: 'F03_AUTH_SECURITY',
    title: 'Authentication, Authorization & Secret Security',
    focus:
      'Verify zero hardcoded secrets, safe HTML/eval usage, TLS verification, tenant isolation, and fail-closed authorization checks.',
  },
  {
    id: 'F04_ARCHITECTURE_INVARIANTS',
    title: 'Architecture & CODE.md Invariants',
    focus:
      'Verify layering boundaries, CODE.md custom forbidden patterns, type safety (no silent any/ts-ignore escapes), and clean error handling.',
  },
] as const;

export function assertDistinctReviewerModel(
  reviewerModelId: string,
  implementerModelId: string | undefined,
  forbidSelfApproval: boolean
): void {
  if (!forbidSelfApproval || !implementerModelId) {
    return;
  }
  const normalizedReviewer = reviewerModelId.trim().toLowerCase();
  const normalizedImplementer = implementerModelId.trim().toLowerCase();
  if (normalizedReviewer === normalizedImplementer) {
    throw new Error(
      `Self-approval forbidden: reviewer model "${reviewerModelId}" matches implementer model "${implementerModelId}".`
    );
  }
}

interface RawLlmFinding {
  severity?: unknown;
  file?: unknown;
  line?: unknown;
  category?: unknown;
  title?: unknown;
  message?: unknown;
  suggestion?: unknown;
}

interface RawLlmResponse {
  summary?: unknown;
  findings?: unknown;
}

function normalizeSeverity(raw: unknown): Severity {
  if (raw === 'P0' || raw === 'P1' || raw === 'P2') {
    return raw;
  }
  return 'P1';
}

function parseJsonPayload(text: string): RawLlmResponse {
  const trimmed = text.trim();
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? (fenceMatch[1] ?? '').trim() : trimmed;

  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  const jsonSlice =
    firstBrace >= 0 && lastBrace > firstBrace
      ? candidate.slice(firstBrace, lastBrace + 1)
      : candidate;

  return JSON.parse(jsonSlice) as RawLlmResponse;
}

function mapLlmFindings(
  axis: ReviewAxisId,
  rawFindings: unknown
): ReviewFinding[] {
  if (!Array.isArray(rawFindings)) {
    return [];
  }
  const out: ReviewFinding[] = [];
  rawFindings.forEach((entry, index) => {
    const item = entry as RawLlmFinding;
    const file = typeof item.file === 'string' && item.file.length > 0 ? item.file : 'PR_SCOPE';
    const line =
      typeof item.line === 'number' && Number.isInteger(item.line) && item.line > 0
        ? item.line
        : null;
    const category =
      typeof item.category === 'string' && item.category.length > 0
        ? item.category.toUpperCase()
        : axis;
    const title =
      typeof item.title === 'string' && item.title.length > 0
        ? item.title
        : 'Normative review finding';
    const message =
      typeof item.message === 'string' && item.message.length > 0
        ? item.message
        : title;
    const suggestion =
      typeof item.suggestion === 'string' && item.suggestion.length > 0
        ? item.suggestion
        : undefined;

    out.push({
      id: `${axis}:${index + 1}:${file}:${line ?? 0}`,
      severity: normalizeSeverity(item.severity),
      file,
      line,
      category,
      title,
      message,
      suggestion,
      source: axis,
    });
  });
  return out;
}

function buildAxisPrompts(input: AxisReviewInput): {
  systemPrompt: string;
  userPrompt: string;
} {
  const systemPrompt = [
    `You are an independent normative code reviewer assigned strictly to axis ${input.axis} (${input.axisTitle}).`,
    `Focus: ${input.axisFocus}`,
    'Return ONLY valid JSON matching: {"summary": string, "findings": [{"severity": "P0"|"P1"|"P2", "file": string, "line": number|null, "category": string, "title": string, "message": string, "suggestion"?: string}]}.',
    'Cite exact target file paths and [L<n>] line numbers from the diff. Do not invent code or file paths not present in the diff.',
  ].join('\n');

  const specSection = formatSpecForAxis(input.spec, input.axis);
  const diffSection = formatDiffForPrompt(input.files);

  const userPrompt = [
    '=== CODE.md SPECIFICATION ===',
    specSection,
    '',
    '=== PREFLIGHT METRICS ===',
    JSON.stringify(input.preflight.metrics),
    '',
    '=== UNIFIED DIFF ===',
    diffSection,
  ].join('\n');

  return { systemPrompt, userPrompt };
}

export interface AnthropicReviewerOptions {
  apiKey?: string;
  modelId?: string;
  endpoint?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * Reviewer powered by Anthropic's Messages API via native fetch.
 */
export class AnthropicReviewer implements ReviewerProvider {
  public readonly name = 'anthropic';
  public readonly modelId: string;
  private readonly apiKey: string;
  private readonly endpoint: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: AnthropicReviewerOptions = {}) {
    const apiKey = options.apiKey ?? process.env['ANTHROPIC_API_KEY'] ?? '';
    if (!apiKey) {
      throw new Error('AnthropicReviewer requires ANTHROPIC_API_KEY to be set.');
    }
    this.apiKey = apiKey;
    this.modelId = options.modelId ?? 'claude-3-7-sonnet-latest';
    this.endpoint = options.endpoint ?? 'https://api.anthropic.com/v1/messages';
    this.timeoutMs = options.timeoutMs ?? 45_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  public async reviewAxis(input: AxisReviewInput): Promise<AxisReviewOutput> {
    const started = Date.now();
    const { systemPrompt, userPrompt } = buildAxisPrompts(input);

    const response = await this.fetchImpl(this.endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': this.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: this.modelId,
        max_tokens: 1800,
        temperature: 0,
        system: systemPrompt,
        messages: [{ role: 'user', content: userPrompt }],
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!response.ok) {
      const errorBody = await response.text().catch(() => '');
      throw new Error(
        `Anthropic API error (${response.status}) on ${input.axis}: ${errorBody.slice(0, 300)}`
      );
    }

    const payload = (await response.json()) as {
      content?: Array<{ type?: string; text?: string }>;
    };
    const textBlock = payload.content?.find((c) => c.type === 'text')?.text ?? '{}';
    const parsed = parseJsonPayload(textBlock);

    return {
      axis: input.axis,
      reviewerName: this.name,
      modelId: this.modelId,
      summary:
        typeof parsed.summary === 'string' && parsed.summary.length > 0
          ? parsed.summary
          : `${input.axis} review completed.`,
      findings: mapLlmFindings(input.axis, parsed.findings),
      durationMs: Date.now() - started,
    };
  }
}

export interface OpenAICompatibleReviewerOptions {
  apiKey?: string;
  modelId?: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * Reviewer powered by OpenAI or OpenAI-compatible Chat Completions API via native fetch.
 */
export class OpenAICompatibleReviewer implements ReviewerProvider {
  public readonly name = 'openai';
  public readonly modelId: string;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OpenAICompatibleReviewerOptions = {}) {
    const apiKey = options.apiKey ?? process.env['OPENAI_API_KEY'] ?? '';
    if (!apiKey) {
      throw new Error('OpenAICompatibleReviewer requires OPENAI_API_KEY to be set.');
    }
    this.apiKey = apiKey;
    this.modelId = options.modelId ?? 'gpt-4o-mini';
    this.baseUrl = (options.baseUrl ?? 'https://api.openai.com/v1').replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? 45_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  public async reviewAxis(input: AxisReviewInput): Promise<AxisReviewOutput> {
    const started = Date.now();
    const { systemPrompt, userPrompt } = buildAxisPrompts(input);

    const response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: this.modelId,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!response.ok) {
      const errorBody = await response.text().catch(() => '');
      throw new Error(
        `OpenAI API error (${response.status}) on ${input.axis}: ${errorBody.slice(0, 300)}`
      );
    }

    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = payload.choices?.[0]?.message?.content ?? '{}';
    const parsed = parseJsonPayload(content);

    return {
      axis: input.axis,
      reviewerName: this.name,
      modelId: this.modelId,
      summary:
        typeof parsed.summary === 'string' && parsed.summary.length > 0
          ? parsed.summary
          : `${input.axis} review completed.`,
      findings: mapLlmFindings(input.axis, parsed.findings),
      durationMs: Date.now() - started,
    };
  }
}

interface HeuristicLineRule {
  id: string;
  axis: ReviewAxisId;
  category: string;
  severity: Severity;
  title: string;
  message: string;
  suggestion: string;
  regex: RegExp;
  skipTests?: boolean;
}

const BUILTIN_HEURISTIC_RULES: HeuristicLineRule[] = [
  // F01: Scope & completeness
  {
    id: 'F01_TODO_FIXME',
    axis: 'F01_REQUIREMENTS_SCOPE',
    category: 'INCOMPLETE_WORK',
    severity: 'P2',
    title: 'Unresolved TODO/FIXME marker in added code',
    message: 'Added code introduces a TODO/FIXME comment that may indicate unfinished scope.',
    suggestion: 'Complete the implementation or link a tracked issue before merging.',
    regex: /\b(?:TODO|FIXME|XXX)\b/,
  },
  // F02: Data & Query Safety
  {
    id: 'F02_SQL_INTERPOLATION',
    axis: 'F02_DATA_QUERY_SAFETY',
    category: 'RAW_SQL_INTERPOLATION',
    severity: 'P0',
    title: 'Parameterized query invariant violated',
    message: 'SQL query interpolates dynamic input directly into a query string.',
    suggestion: 'Bind query arguments using parameterized placeholders ($1, ?).',
    regex:
      /`[^`]*\b(?:SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM|WITH)\b[^`]*\$\{[^}]+\}[^`]*`/i,
    skipTests: true,
  },
  {
    id: 'F02_SELECT_STAR',
    axis: 'F02_DATA_QUERY_SAFETY',
    category: 'UNBOUNDED_SELECT_STAR',
    severity: 'P2',
    title: 'SELECT * query avoids explicit column projection',
    message: 'Using SELECT * couples queries to schema drift and may expose unintended columns.',
    suggestion: 'List explicit columns required by the caller.',
    regex: /\bSELECT\s+\*\s+FROM\b/i,
    skipTests: true,
  },
  // F03: Auth & Security
  {
    id: 'F03_TLS_DISABLED',
    axis: 'F03_AUTH_SECURITY',
    category: 'INSECURE_TLS',
    severity: 'P0',
    title: 'TLS certificate verification disabled',
    message: 'Setting rejectUnauthorized: false disables TLS verification and enables MITM attacks.',
    suggestion: 'Remove rejectUnauthorized: false and configure trusted CA certificates.',
    regex: /\brejectUnauthorized\s*:\s*false\b/,
    skipTests: true,
  },
  {
    id: 'F03_DANGEROUS_EVAL_OR_HTML',
    axis: 'F03_AUTH_SECURITY',
    category: 'CODE_OR_XSS_INJECTION',
    severity: 'P0',
    title: 'Dangerous dynamic execution or raw HTML sink',
    message: 'Detected eval(), new Function(), or dangerouslySetInnerHTML in added code.',
    suggestion: 'Avoid eval/Function and sanitize or escape rendered markup.',
    regex: /(?:\beval\s*\(|\bnew\s+Function\s*\(|dangerouslySetInnerHTML)/,
    skipTests: true,
  },
  {
    id: 'F03_WEAK_HASH',
    axis: 'F03_AUTH_SECURITY',
    category: 'WEAK_CRYPTO',
    severity: 'P1',
    title: 'Weak cryptographic hash algorithm (MD5/SHA1)',
    message: 'Detected createHash("md5") or createHash("sha1") in non-test code.',
    suggestion: 'Use SHA-256 or a password KDF (scrypt/Argon2) depending on the use case.',
    regex: /createHash\s*\(\s*['"](?:md5|sha1)['"]\s*\)/i,
    skipTests: true,
  },
  // F04: Architecture & Invariants
  {
    id: 'F04_TYPE_ESCAPE',
    axis: 'F04_ARCHITECTURE_INVARIANTS',
    category: 'TYPE_SAFETY_ESCAPE',
    severity: 'P1',
    title: 'TypeScript type-check suppression (@ts-ignore / @ts-nocheck)',
    message: 'Added code suppresses the TypeScript compiler instead of fixing types.',
    suggestion: 'Model the types accurately or narrow with runtime guards.',
    regex: /@ts-(?:ignore|nocheck)\b/,
    skipTests: true,
  },
  {
    id: 'F04_EMPTY_CATCH',
    axis: 'F04_ARCHITECTURE_INVARIANTS',
    category: 'SWALLOWED_ERROR',
    severity: 'P1',
    title: 'Empty catch block swallows errors silently',
    message: 'Empty catch block hides failures and breaks observability.',
    suggestion: 'Handle, log with context, or rethrow the caught error.',
    regex: /catch\s*(?:\([^)]*\))?\s*\{\s*\}/,
    skipTests: true,
  },
];

function evaluateCustomForbiddenRule(
  rule: ForbiddenPatternRule,
  axis: ReviewAxisId,
  files: ChangedFile[],
  spec: CodeSpec
): ReviewFinding[] {
  const targetAxis = rule.axis ?? 'F04_ARCHITECTURE_INVARIANTS';
  if (targetAxis !== axis) {
    return [];
  }

  const regex = new RegExp(rule.pattern, rule.flags);
  const findings: ReviewFinding[] = [];

  for (const file of files) {
    if (file.status === 'deleted' || file.status === 'binary') {
      continue;
    }
    if (isTestFile(file.path, spec)) {
      continue;
    }
    for (const hunk of file.hunks) {
      for (const line of hunk.lines) {
        if (line.type !== 'added' || line.newLineNumber === null) {
          continue;
        }
        if (regex.test(line.content)) {
          findings.push({
            id: `SPEC_${rule.id}:${file.path}:${line.newLineNumber}`,
            severity: rule.severity,
            file: file.path,
            line: line.newLineNumber,
            category: `CODE_SPEC_${rule.id}`,
            title: `CODE.md rule violated: ${rule.id}`,
            message: rule.message,
            suggestion: 'Update the change to comply with CODE.md.',
            source: axis,
          });
        }
      }
    }
  }

  return findings;
}

/**
 * Deterministic offline analyzer evaluating CODE.md forbidden patterns,
 * protected paths, and axis-specific invariants with zero network calls.
 */
export class HeuristicRuleReviewer implements ReviewerProvider {
  public readonly name = 'heuristic';
  public readonly modelId = 'heuristic-offline-v1';

  public async reviewAxis(input: AxisReviewInput): Promise<AxisReviewOutput> {
    const started = Date.now();
    const findings: ReviewFinding[] = [];

    if (input.axis === 'F01_REQUIREMENTS_SCOPE' && input.spec.protectedPaths.length > 0) {
      for (const file of input.files) {
        const matchedProtected = input.spec.protectedPaths.find(
          (prefix) => file.path === prefix || file.path.startsWith(prefix)
        );
        if (matchedProtected) {
          findings.push({
            id: `F01_PROTECTED_PATH:${file.path}`,
            severity: 'P1',
            file: file.path,
            line: null,
            category: 'PROTECTED_PATH_MODIFIED',
            title: 'Protected path modified without explicit sign-off',
            message: `File "${file.path}" matches CODE.md protected path "${matchedProtected}".`,
            suggestion: 'Ensure owner review and migration/rollback verification are attached.',
            source: input.axis,
          });
        }
      }
    }

    for (const rule of input.spec.forbiddenPatterns) {
      findings.push(
        ...evaluateCustomForbiddenRule(rule, input.axis, input.files, input.spec)
      );
    }

    const axisRules = BUILTIN_HEURISTIC_RULES.filter((r) => r.axis === input.axis);
    for (const file of input.files) {
      if (file.status === 'deleted' || file.status === 'binary') {
        continue;
      }
      const fileIsTest = isTestFile(file.path, input.spec);

      for (const hunk of file.hunks) {
        for (const line of hunk.lines) {
          if (line.type !== 'added' || line.newLineNumber === null) {
            continue;
          }
          for (const rule of axisRules) {
            if (rule.skipTests && fileIsTest) {
              continue;
            }
            if (rule.regex.test(line.content)) {
              findings.push({
                id: `${rule.id}:${file.path}:${line.newLineNumber}`,
                severity: rule.severity,
                file: file.path,
                line: line.newLineNumber,
                category: rule.category,
                title: rule.title,
                message: rule.message,
                suggestion: rule.suggestion,
                source: input.axis,
              });
            }
          }
        }
      }
    }

    const summary =
      findings.length === 0
        ? `No ${input.axisTitle.toLowerCase()} violations detected.`
        : `Detected ${findings.length} ${input.axisTitle.toLowerCase()} finding(s).`;

    return {
      axis: input.axis,
      reviewerName: this.name,
      modelId: this.modelId,
      summary,
      findings,
      durationMs: Date.now() - started,
    };
  }
}
