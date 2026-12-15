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

- [P0] NO_FLOAT_MONEY | /\bparseFloat\s*\(.*(?:amount|price|cents|total)/i | F02 | Store and compute currency amounts strictly in integer minor units (cents).
- [P1] NO_SYNC_FS_IN_HANDLERS | /\bfs\.(?:readFileSync|writeFileSync)\b/ | F04 | Avoid blocking synchronous filesystem calls in request handlers.

## F01_REQUIREMENTS_SCOPE

- Every PR modifying `src/` must add or update corresponding tests under `test/`.
- Changes to protected billing or migration paths require explicit owner review.
- UI component modifications must attach Playwright E2E evidence (`report.json`, screenshots, or trace).

## F02_DATA_QUERY_SAFETY

- All SQL queries must use parameterized placeholders (`$1`, `$2`). Never interpolate variables into SQL strings.
- Avoid `SELECT *` queries; explicitly list columns returned to API consumers.

## F03_AUTH_SECURITY

- Never hardcode Stripe, AWS, or API secret keys in source files.
- Never disable TLS certificate validation (`rejectUnauthorized: false`).
- Never use `dangerouslySetInnerHTML` or `eval()` in checkout UI or handlers.

## F04_ARCHITECTURE_INVARIANTS

- Do not swallow errors in empty `catch {}` blocks.
- Do not bypass TypeScript checking with `@ts-ignore` or `@ts-nocheck`.
