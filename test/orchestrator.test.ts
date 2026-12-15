import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AnthropicReviewer,
  AXIS_DEFINITIONS,
  OpenAICompatibleReviewer,
} from '../src/axes.js';
import { deduplicateFindings, runPrReview } from '../src/orchestrator.js';
import type {
  AxisReviewInput,
  AxisReviewOutput,
  ReviewerProvider,
  ReviewFinding,
} from '../src/types.js';

describe('runPrReview orchestrator', () => {
  it('invokes all 4 normative review axes in parallel', async () => {
    const activeAtStart: number[] = [];
    let inflight = 0;

    const parallelSpyProvider: ReviewerProvider = {
      name: 'spy',
      modelId: 'spy-reviewer-v1',
      async reviewAxis(input: AxisReviewInput): Promise<AxisReviewOutput> {
        inflight += 1;
        activeAtStart.push(inflight);
        await new Promise((resolve) => setTimeout(resolve, 15));
        inflight -= 1;
        return {
          axis: input.axis,
          reviewerName: 'spy',
          modelId: 'spy-reviewer-v1',
          summary: `Checked ${input.axis}`,
          findings: [],
          durationMs: 15,
        };
      },
    };

    const result = await runPrReview({
      diffText: [
        'diff --git a/src/math.ts b/src/math.ts',
        '--- a/src/math.ts',
        '+++ b/src/math.ts',
        '@@ -1 +1,2 @@',
        ' export const add = (a: number, b: number) => a + b;',
        '+export const sub = (a: number, b: number) => a - b;',
        'diff --git a/test/math.test.ts b/test/math.test.ts',
        '--- a/test/math.test.ts',
        '+++ b/test/math.test.ts',
        '@@ -1 +1,2 @@',
        '+assert.equal(sub(3, 1), 2);',
      ].join('\n'),
      provider: parallelSpyProvider,
    });

    assert.equal(result.verdict, 'APPROVE');
    assert.equal(result.axes.length, AXIS_DEFINITIONS.length);
    assert.ok(
      Math.max(...activeAtStart) === 4,
      `Expected 4 concurrent axis invocations, saw max inflight=${Math.max(...activeAtStart)}`
    );
  });

  it('deduplicates findings by file:line + category keeping highest severity', () => {
    const dupes: ReviewFinding[] = [
      {
        id: 'a',
        severity: 'P1',
        file: 'src/repo.ts',
        line: 14,
        category: 'RAW_SQL_INTERPOLATION',
        title: 'Axis warning',
        message: 'SQL interpolation',
        source: 'F02_DATA_QUERY_SAFETY',
      },
      {
        id: 'b',
        severity: 'P0',
        file: 'src/repo.ts',
        line: 14,
        category: 'RAW_SQL_INTERPOLATION',
        title: 'Preflight critical',
        message: 'SQL interpolation',
        source: 'static-preflight',
      },
      {
        id: 'c',
        severity: 'P2',
        file: 'src/repo.ts',
        line: 20,
        category: 'TODO_COMMENT',
        title: 'Minor TODO',
        message: 'Follow up',
        source: 'F01_REQUIREMENTS_SCOPE',
      },
    ];

    const deduped = deduplicateFindings(dupes);
    assert.equal(deduped.length, 2);
    assert.equal(deduped[0]!.severity, 'P0');
    assert.equal(deduped[0]!.id, 'b');
    assert.equal(deduped[1]!.severity, 'P2');
  });

  it('forbids self-approval when reviewer model matches implementerModel', async () => {
    const sameModelProvider: ReviewerProvider = {
      name: 'anthropic',
      modelId: 'claude-sonnet-4-20250514',
      async reviewAxis(input) {
        return {
          axis: input.axis,
          reviewerName: 'anthropic',
          modelId: 'claude-sonnet-4-20250514',
          summary: 'ok',
          findings: [],
          durationMs: 1,
        };
      },
    };

    await assert.rejects(
      () =>
        runPrReview({
          diffText: '',
          provider: sameModelProvider,
          implementerModel: 'claude-sonnet-4-20250514',
        }),
      /Self-approval forbidden/
    );
  });

  it('parses Anthropic and OpenAI-compatible JSON responses via native fetch', async () => {
    const anthropicFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          content: [
            {
              type: 'text',
              text: '```json\n{"summary":"Tenant check missing","findings":[{"severity":"P0","file":"src/sub.ts","line":8,"category":"MISSING_TENANT_SCOPE","title":"Unscoped subscription update","message":"Query updates subscription without tenantId predicate."}]}\n```',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );

    const anthropic = new AnthropicReviewer({
      apiKey: 'test-key',
      modelId: 'claude-reviewer',
      fetchImpl: anthropicFetch,
    });

    const openaiFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  summary: 'Clean',
                  findings: [],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );

    const openai = new OpenAICompatibleReviewer({
      apiKey: 'test-openai-key',
      modelId: 'gpt-reviewer',
      fetchImpl: openaiFetch,
    });

    const result = await runPrReview({
      diffText: [
        'diff --git a/src/sub.ts b/src/sub.ts',
        '--- a/src/sub.ts',
        '+++ b/src/sub.ts',
        '@@ -6,1 +6,4 @@',
        ' export async function cancel(db: any, id: string) {',
        '+  await db.query("UPDATE subscriptions SET canceled = true WHERE id = $1", [id]);',
        ' }',
        'diff --git a/test/sub.test.ts b/test/sub.test.ts',
        '--- a/test/sub.test.ts',
        '+++ b/test/sub.test.ts',
        '@@ -1 +1,2 @@',
        '+assert.ok(true);',
      ].join('\n'),
      provider: openai,
      axisProviders: {
        F03_AUTH_SECURITY: anthropic,
      },
      implementerModel: 'codex-implementer',
    });

    assert.equal(result.verdict, 'REQUEST_CHANGES');
    assert.ok(
      result.findings.some((f) => f.category === 'MISSING_TENANT_SCOPE' && f.line === 8)
    );
  });

  it('approves clean PRs even when only advisory P2 findings are present', async () => {
    const result = await runPrReview({
      diffText: [
        'diff --git a/src/pricing.ts b/src/pricing.ts',
        '--- a/src/pricing.ts',
        '+++ b/src/pricing.ts',
        '@@ -1 +1,3 @@',
        ' export function applyDiscount(cents: number, pct: number): number {',
        '+  // TODO: support promo stack limits in v2',
        '+  return Math.round(cents * (1 - pct / 100));',
        ' }',
        'diff --git a/test/pricing.test.ts b/test/pricing.test.ts',
        '--- a/test/pricing.test.ts',
        '+++ b/test/pricing.test.ts',
        '@@ -1 +1,2 @@',
        '+assert.equal(applyDiscount(1000, 10), 900);',
      ].join('\n'),
    });

    assert.equal(result.verdict, 'APPROVE');
    assert.equal(result.metrics.p0Count, 0);
    assert.equal(result.metrics.p1Count, 0);
    assert.equal(result.metrics.p2Count, 1);
  });
});
