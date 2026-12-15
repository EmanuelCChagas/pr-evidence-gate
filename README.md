# pr-evidence-gate

A zero-runtime-dependency TypeScript / Node 22 normative Pull Request review orchestrator and Playwright E2E evidence verifier driven by a repository's `CODE.md` specification.

## Why Vibe-Coded PRs Break Production

AI-assisted coding dramatically increases diff velocity, which exposes four recurring failure modes in standard CI:

1. **Self-approval blind spots** — When the same model family generates a PR and summarizes its own diff, subtle architectural or security regressions pass unchallenged.
2. **Prose-only specs** — Coding conventions live in wikis instead of machine-enforceable invariants tied to exact `file:line` diffs.
3. **Expensive LLM noise on trivial bugs** — Paying tokens to catch hardcoded keys, raw SQL string interpolation, leftover `console.log`s, or missing tests wastes latency and budget.
4. **Unverified UI changes** — Frontend PRs merge with green unit tests while checkout flows, layouts, or event handlers are broken in a real browser.

`pr-evidence-gate` turns a repository's `CODE.md` into an automated merge gate combining deterministic preflight checks, four parallel orthogonal reviewers, and cryptographic SHA-256 verification of Playwright E2E artifacts.

## Architecture

```mermaid
flowchart LR
    Diff["Unified Git Diff"] --> Preflight["Deterministic Preflight Gate (Secrets, SQLi, Debug, Scope)"]
    Spec["CODE.md Spec"] --> Preflight
    Spec --> Axes

    subgraph Axes["4 Parallel Normative Reviewers (No Self-Approval)"]
        F01["F01: Requirements & Scope"]
        F02["F02: Data & Query Safety"]
        F03["F03: Auth & Security"]
        F04["F04: Architecture Invariants"]
    end

    Preflight --> Axes
    Artifacts["Playwright Artifacts (.mp4, .png, trace.zip, report.json)"] --> Evidence["Playwright SHA-256 Evidence Verifier"]

    Axes --> Aggregator["Deduplicator & Verdict Gate (P0/P1 => REQUEST_CHANGES)"]
    Evidence --> Aggregator
    Preflight --> Aggregator
    Aggregator --> Report["GitHub PR Markdown / JSON Report"]
```

## Quickstart

Install dependencies, build, and run the offline demo against the bundled SaaS checkout example:

```bash
npm install
npm run build
npx pr-evidence-gate review --diff examples/unsafe-checkout.diff --spec examples/CODE.md
```

To fail CI (`exit 1`) when blocking `P0` or `P1` findings are present:

```bash
npx pr-evidence-gate review \
  --diff examples/unsafe-checkout.diff \
  --spec examples/CODE.md \
  --enforce
```

### CLI Options

```text
pr-evidence-gate review --diff <file> --spec <CODE.md> [options]

Options:
  --diff <file>                Path to unified git diff file (required)
  --spec <CODE.md>             Path to repository CODE.md specification (required)
  --evidence <dir>             Path to Playwright artifacts directory
  --format <markdown|json>     Output format (default: markdown)
  --provider <kind>            heuristic | anthropic | openai (default: heuristic)
  --model <id>                 Override reviewer model ID (for anthropic/openai)
  --implementer-model <id>     Implementer model ID to enforce non-self-approval
  --enforce                    Exit with code 1 when verdict is REQUEST_CHANGES
```

## `CODE.md` Specification Format

`CODE.md` uses standard Markdown headings and bullet directives:

```markdown
# SaaS Billing & Checkout CODE.md Specification

## Gate Settings

- maxChangedFiles: 12
- maxAddedLines: 500
- requireTestsForSrc: true
- requireEvidenceForUi: true
- forbidSelfApproval: true
- srcPathPrefixes: src/
- testPathPatterns: test/, .test., .spec.
- uiPathPatterns: src/ui/, .tsx

## Protected Paths

- src/billing/webhookSignature.ts
- migrations/

## Forbidden Patterns

- [P0] NO_FLOAT_MONEY | /\bparseFloat\s*\(.*(?:amount|price|cents|total)/i | F02 | Store currency in integer cents.
- [P1] NO_SYNC_FS | /\bfs\.(?:readFileSync|writeFileSync)\b/ | F04 | Avoid blocking filesystem calls in handlers.

## F02_DATA_QUERY_SAFETY

- All SQL queries must use parameterized placeholders ($1, $2).

## F03_AUTH_SECURITY

- Never hardcode provider keys or disable TLS verification.
```

## Reviewer Providers

- **`heuristic` (default, 100% offline):** Evaluates `CODE.md` custom regex rules, protected paths, and built-in axis invariants with zero external API calls.
- **`anthropic`:** Uses native `fetch` against the Anthropic Messages API (`ANTHROPIC_API_KEY`).
- **`openai`:** Uses native `fetch` against OpenAI or any OpenAI-compatible Chat Completions endpoint (`OPENAI_API_KEY`).

When `--implementer-model` is passed and `forbidSelfApproval: true`, the orchestrator refuses to run if the reviewer's `modelId` matches the implementer's model.

## Playwright E2E Evidence Verification

When UI files change (`uiPathPatterns` in `CODE.md`) and `requireEvidenceForUi: true`:

1. Scans the `--evidence` directory recursively for `.mp4`, `.webm`, `.png`, `trace.zip`, and `report.json`.
2. Computes individual `SHA-256` digests and a deterministic bundle manifest digest (`bundleSha256`).
3. Rejects empty (0-byte) or malformed artifacts.
4. Parses Playwright `report.json` pass/fail/flaky/skipped counters and emits a `P0` blocker if any test failed.

## GitHub Actions Usage

```yaml
name: PR Evidence Gate

on:
  pull_request:

jobs:
  pr-gate:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0

      - uses: actions/setup-node@v4
        with:
          node-version: 22

      - name: Generate PR diff
        run: git diff origin/${{ github.base_ref }}...HEAD > pr.diff

      - name: Run Playwright E2E
        run: npx playwright test --reporter=json > test-results/report.json

      - name: Run PR Evidence Gate
        env:
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
        run: |
          npx pr-evidence-gate review \
            --diff pr.diff \
            --spec CODE.md \
            --evidence test-results \
            --provider heuristic \
            --enforce > review.md
```

## License

MIT — Copyright (c) 2026 Emanuel Chagas
