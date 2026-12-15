import type {
  ChangedFile,
  CodeSpec,
  ReviewFinding,
  Severity,
  StaticPreflightResult,
} from './types.js';

interface PatternCheck {
  id: string;
  category: string;
  severity: Severity;
  title: string;
  message: string;
  suggestion: string;
  regex: RegExp;
  scope?: 'all' | 'non-test' | 'test-only';
}

const SECRET_CHECKS: PatternCheck[] = [
  {
    id: 'SECRET_AWS_KEY',
    category: 'HARDCODED_SECRET',
    severity: 'P0',
    title: 'Hardcoded AWS Access Key ID',
    message: 'Detected an AWS Access Key ID literal (AKIA...) in added code.',
    suggestion: 'Load credentials from environment variables or a secret manager.',
    regex: /\bAKIA[0-9A-Z]{16}\b/,
  },
  {
    id: 'SECRET_PRIVATE_KEY',
    category: 'HARDCODED_SECRET',
    severity: 'P0',
    title: 'Hardcoded Private Key Material',
    message: 'Detected a PEM private key header in added code.',
    suggestion: 'Never commit private keys; mount them via secrets at runtime.',
    regex: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/,
  },
  {
    id: 'SECRET_PROVIDER_TOKEN',
    category: 'HARDCODED_SECRET',
    severity: 'P0',
    title: 'Hardcoded API or Bearer Token',
    message: 'Detected a provider API key or Bearer token literal in added code.',
    suggestion: 'Read tokens from secret storage or runtime configuration.',
    regex:
      /(?:\bsk_(?:live|test)_[0-9a-zA-Z]{16,}\b|\bsk-(?:proj|ant|live)-[0-9a-zA-Z_-]{16,}\b|\bgh[po]_[0-9a-zA-Z]{20,}\b|\bxox[baprs]-[0-9a-zA-Z-]{16,}\b|Bearer\s+[A-Za-z0-9._-]{20,})/,
  },
  {
    id: 'SECRET_GENERIC_ASSIGNMENT',
    category: 'HARDCODED_SECRET',
    severity: 'P0',
    title: 'Hardcoded Secret Literal Assignment',
    message: 'Detected a hardcoded secret, password, or API key string assignment.',
    suggestion: 'Use process.env or injected configuration instead of string literals.',
    regex:
      /\b(?:api[_-]?key|secret[_-]?key|client[_-]?secret|auth[_-]?token|db[_-]?password|password)\b\s*[:=]\s*['"][^'"]{10,}['"]/i,
    scope: 'non-test',
  },
];

const SQLI_CHECKS: PatternCheck[] = [
  {
    id: 'SQLI_TEMPLATE_INTERPOLATION',
    category: 'RAW_SQL_INTERPOLATION',
    severity: 'P0',
    title: 'Raw SQL Template Interpolation',
    message: 'SQL statement uses template string interpolation (${...}), creating a SQL injection risk.',
    suggestion: 'Use parameterized queries ($1, ?) or a query builder with bound parameters.',
    regex:
      /`[^`]*\b(?:SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM|WITH)\b[^`]*\$\{[^}]+\}[^`]*`/i,
    scope: 'non-test',
  },
  {
    id: 'SQLI_STRING_CONCAT',
    category: 'RAW_SQL_INTERPOLATION',
    severity: 'P0',
    title: 'Raw SQL String Concatenation',
    message: 'SQL query appears to concatenate dynamic expressions with +.',
    suggestion: 'Replace string concatenation with parameterized SQL placeholders.',
    regex:
      /['"][^'"]*\b(?:SELECT\s+.+\s+FROM|INSERT\s+INTO|UPDATE\s+\S+\s+SET|DELETE\s+FROM)\b[^'"]*['"]\s*\+\s*[A-Za-z_]/i,
    scope: 'non-test',
  },
];

const DEBUG_CHECKS: PatternCheck[] = [
  {
    id: 'DEBUG_CONSOLE_LOG',
    category: 'LEFTOVER_DEBUG',
    severity: 'P1',
    title: 'Leftover console.log/console.debug statement',
    message: 'Found leftover console.log or console.debug in source code.',
    suggestion: 'Remove debug logging or replace with the structured application logger.',
    regex: /\bconsole\.(?:log|debug)\s*\(/,
    scope: 'non-test',
  },
  {
    id: 'DEBUG_STATEMENT',
    category: 'LEFTOVER_DEBUG',
    severity: 'P1',
    title: 'Leftover debugger statement',
    message: 'Found a debugger breakpoint statement in added code.',
    suggestion: 'Remove the debugger statement before merging.',
    regex: /\bdebugger\b\s*;?/,
  },
  {
    id: 'TEST_ONLY_FOCUS',
    category: 'LEFTOVER_DEBUG',
    severity: 'P1',
    title: 'Focused test (.only) left in test suite',
    message: 'Found .only() in test code, which silently skips the remaining suite in CI.',
    suggestion: 'Remove .only so the full test suite executes.',
    regex: /\b(?:describe|it|test)\.only\s*\(/,
    scope: 'test-only',
  },
];

function matchesAnyPattern(filePath: string, patterns: string[]): boolean {
  const normalized = filePath.replace(/\\/g, '/');
  return patterns.some((pattern) => {
    if (pattern.startsWith('.')) {
      return normalized.endsWith(pattern) || normalized.includes(pattern);
    }
    return normalized.startsWith(pattern) || normalized.includes(`/${pattern}`) || normalized.includes(pattern);
  });
}

export function isTestFile(filePath: string, spec: CodeSpec): boolean {
  return matchesAnyPattern(filePath, spec.testPathPatterns);
}

export function isSourceFile(filePath: string, spec: CodeSpec): boolean {
  if (isTestFile(filePath, spec)) {
    return false;
  }
  return matchesAnyPattern(filePath, spec.srcPathPrefixes);
}

export function isUiFile(filePath: string, spec: CodeSpec): boolean {
  if (isTestFile(filePath, spec)) {
    return false;
  }
  return matchesAnyPattern(filePath, spec.uiPathPatterns);
}

export function uiFilesChanged(files: ChangedFile[], spec: CodeSpec): ChangedFile[] {
  return files.filter((file) => file.status !== 'deleted' && isUiFile(file.path, spec));
}

function isCommentOnlyLine(content: string): boolean {
  const trimmed = content.trim();
  return (
    trimmed.startsWith('//') ||
    trimmed.startsWith('/*') ||
    trimmed.startsWith('*') ||
    trimmed.startsWith('#')
  );
}

function runPatternChecksOnFile(
  file: ChangedFile,
  checks: PatternCheck[],
  fileIsTest: boolean,
  findings: ReviewFinding[]
): void {
  if (file.status === 'deleted' || file.status === 'binary') {
    return;
  }

  for (const hunk of file.hunks) {
    for (const line of hunk.lines) {
      if (line.type !== 'added' || line.newLineNumber === null) {
        continue;
      }
      if (isCommentOnlyLine(line.content)) {
        continue;
      }

      for (const check of checks) {
        if (check.scope === 'non-test' && fileIsTest) {
          continue;
        }
        if (check.scope === 'test-only' && !fileIsTest) {
          continue;
        }
        if (check.regex.test(line.content)) {
          findings.push({
            id: `${check.id}:${file.path}:${line.newLineNumber}`,
            severity: check.severity,
            file: file.path,
            line: line.newLineNumber,
            category: check.category,
            title: check.title,
            message: check.message,
            suggestion: check.suggestion,
            source: 'static-preflight',
          });
        }
      }
    }
  }
}

/**
 * Runs deterministic preflight checks before invoking any LLM reviewers.
 */
export function runStaticChecks(
  files: ChangedFile[],
  spec: CodeSpec
): StaticPreflightResult {
  const findings: ReviewFinding[] = [];
  const totalAdded = files.reduce((sum, f) => sum + f.addedCount, 0);
  const totalRemoved = files.reduce((sum, f) => sum + f.removedCount, 0);

  const srcFilesChanged = files
    .filter((f) => isSourceFile(f.path, spec))
    .map((f) => f.path);
  const testFilesChanged = files
    .filter((f) => isTestFile(f.path, spec))
    .map((f) => f.path);
  const uiChanged = uiFilesChanged(files, spec).map((f) => f.path);

  if (files.length > spec.maxChangedFiles) {
    findings.push({
      id: 'OVERSIZED_PR_FILES',
      severity: 'P1',
      file: 'PR_SCOPE',
      line: null,
      category: 'OVERSIZED_PR',
      title: 'Pull Request exceeds maxChangedFiles limit',
      message: `PR modifies ${files.length} files, exceeding CODE.md limit of ${spec.maxChangedFiles}.`,
      suggestion: 'Split the PR into smaller, independently reviewable changesets.',
      source: 'static-preflight',
    });
  }

  if (totalAdded > spec.maxAddedLines) {
    findings.push({
      id: 'OVERSIZED_PR_LINES',
      severity: 'P1',
      file: 'PR_SCOPE',
      line: null,
      category: 'OVERSIZED_PR',
      title: 'Pull Request exceeds maxAddedLines limit',
      message: `PR adds ${totalAdded} lines, exceeding CODE.md limit of ${spec.maxAddedLines}.`,
      suggestion: 'Reduce diff size or isolate mechanical/generated edits.',
      source: 'static-preflight',
    });
  }

  if (spec.requireTestsForSrc && srcFilesChanged.length > 0 && testFilesChanged.length === 0) {
    findings.push({
      id: 'MISSING_TESTS_FOR_SRC',
      severity: 'P1',
      file: srcFilesChanged[0] ?? 'src/',
      line: null,
      category: 'MISSING_TESTS',
      title: 'Source changes without corresponding test updates',
      message: `${srcFilesChanged.length} source file(s) changed (${srcFilesChanged.join(', ')}) with 0 test files updated.`,
      suggestion: 'Add or update unit/integration tests covering the modified behavior.',
      source: 'static-preflight',
    });
  }

  const allLineChecks = [...SECRET_CHECKS, ...SQLI_CHECKS, ...DEBUG_CHECKS];
  for (const file of files) {
    const fileIsTest = isTestFile(file.path, spec);
    runPatternChecksOnFile(file, allLineChecks, fileIsTest, findings);
  }

  const hasBlocking = findings.some((f) => f.severity === 'P0' || f.severity === 'P1');

  return {
    passed: !hasBlocking,
    findings,
    metrics: {
      changedFiles: files.length,
      addedLines: totalAdded,
      removedLines: totalRemoved,
      srcFilesChanged,
      testFilesChanged,
      uiFilesChanged: uiChanged,
    },
  };
}
