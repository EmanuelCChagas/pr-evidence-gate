import type {
  CodeSpec,
  ForbiddenPatternRule,
  ReviewAxisId,
  Severity,
} from './types.js';

export const ALL_AXES: readonly ReviewAxisId[] = [
  'F01_REQUIREMENTS_SCOPE',
  'F02_DATA_QUERY_SAFETY',
  'F03_AUTH_SECURITY',
  'F04_ARCHITECTURE_INVARIANTS',
] as const;

export function createDefaultCodeSpec(): CodeSpec {
  return {
    title: 'Default CODE.md Specification',
    maxChangedFiles: 25,
    maxAddedLines: 1200,
    requireTestsForSrc: true,
    requireEvidenceForUi: true,
    forbidSelfApproval: true,
    srcPathPrefixes: ['src/'],
    testPathPatterns: ['test/', 'tests/', '__tests__/', '.test.', '.spec.'],
    uiPathPatterns: ['src/ui/', 'src/components/', 'src/pages/', 'app/', '.tsx', '.jsx'],
    protectedPaths: [],
    forbiddenPatterns: [],
    axisRules: {
      F01_REQUIREMENTS_SCOPE: [],
      F02_DATA_QUERY_SAFETY: [],
      F03_AUTH_SECURITY: [],
      F04_ARCHITECTURE_INVARIANTS: [],
    },
    generalInvariants: [],
  };
}

function normalizeSettingKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/[\s_-]+/g, '');
}

function parseBoolean(value: string): boolean | null {
  const normalized = value.trim().toLowerCase();
  if (normalized === 'true' || normalized === 'yes' || normalized === '1') {
    return true;
  }
  if (normalized === 'false' || normalized === 'no' || normalized === '0') {
    return false;
  }
  return null;
}

function parseListValue(raw: string): string[] {
  return raw
    .split(',')
    .map((part) => part.trim().replace(/^`|`$/g, '').replace(/^['"]|['"]$/g, ''))
    .filter((part) => part.length > 0);
}

function parseSeverityToken(raw: string | undefined): Severity {
  if (!raw) {
    return 'P1';
  }
  const upper = raw.trim().toUpperCase();
  if (upper === 'P0' || upper === 'P1' || upper === 'P2') {
    return upper;
  }
  return 'P1';
}

function parseAxisToken(raw: string | undefined): ReviewAxisId | undefined {
  if (!raw) {
    return undefined;
  }
  const upper = raw.trim().toUpperCase();
  for (const axis of ALL_AXES) {
    if (upper === axis || upper.startsWith(axis.slice(0, 3))) {
      return axis;
    }
  }
  return undefined;
}

/**
 * Parses a forbidden-pattern bullet line. Supported formats:
 * - `[P0] RULE_ID | /regex/flags | Message`
 * - `[P0] RULE_ID | /regex/flags | F02 | Message`
 * - `[P0] RULE_ID | /regex/flags | Message | F02`
 * - `[P0] RULE_ID (F02): /regex/flags — Message`
 * - `/regex/flags — Message`
 */
function parseForbiddenPatternLine(
  bulletText: string,
  index: number
): ForbiddenPatternRule | null {
  // Match optional `[P0] RULE_ID (F02):` / `[P0] RULE_ID |`, then `/regex/flags`, then trailing separator and metadata.
  const structuredMatch = bulletText.match(
    /^(?:`?\[(P[012])\]`?\s*)?(?:`?([A-Za-z0-9_-]+)`?(?:\s*\((F0[1-4])\))?\s*(?:\||:)\s*)?`?(\/(?:\\.|[^/])+\/[dgimsuvy]*)`?\s*(?:\||—|--|-|:)\s*(.+)$/i
  );

  if (structuredMatch) {
    const severity = parseSeverityToken(structuredMatch[1]);
    const id = structuredMatch[2] || `CUSTOM_RULE_${index}`;
    let axis = parseAxisToken(structuredMatch[3]);
    const regexRaw = structuredMatch[4] ?? '';
    const remainder = (structuredMatch[5] ?? '').trim();

    const extracted = extractRegex(regexRaw);
    if (!extracted) {
      throw new Error(`Invalid regex in CODE.md forbidden pattern "${id}": ${regexRaw}`);
    }

    let message = remainder;
    if (remainder.includes('|')) {
      const parts = remainder
        .split('|')
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      if (parts.length >= 2) {
        const firstAxis = parseAxisToken(parts[0]);
        const lastAxis = parseAxisToken(parts[parts.length - 1]);
        if (firstAxis) {
          axis = axis ?? firstAxis;
          message = parts.slice(1).join(' | ');
        } else if (lastAxis) {
          axis = axis ?? lastAxis;
          message = parts.slice(0, -1).join(' | ');
        }
      }
    }

    return {
      id,
      pattern: extracted.pattern,
      flags: extracted.flags,
      severity,
      message: message || `Matched forbidden pattern ${id}`,
      axis,
    };
  }

  return null;
}

function extractRegex(raw: string): { pattern: string; flags: string } | null {
  const trimmed = raw.trim();
  const slashMatch = trimmed.match(/^\/(.+)\/([dgimsuvy]*)$/);
  const pattern = slashMatch ? slashMatch[1] ?? '' : trimmed;
  const rawFlags = slashMatch ? slashMatch[2] ?? '' : '';
  // Strip stateful global/sticky flags so per-line matching is deterministic.
  const flags = rawFlags.replace(/[gy]/g, '');

  if (pattern.length === 0) {
    return null;
  }

  try {
    new RegExp(pattern, flags);
  } catch {
    return null;
  }

  return { pattern, flags };
}

function detectAxisHeading(heading: string): ReviewAxisId | null {
  const upper = heading.toUpperCase();
  for (const axis of ALL_AXES) {
    if (upper.includes(axis) || upper.includes(axis.slice(0, 3))) {
      return axis;
    }
  }
  if (upper.includes('REQUIREMENT') || upper.includes('SCOPE') || upper.includes('TEST')) {
    return 'F01_REQUIREMENTS_SCOPE';
  }
  if (upper.includes('DATA') || upper.includes('QUERY') || upper.includes('SQL')) {
    return 'F02_DATA_QUERY_SAFETY';
  }
  if (upper.includes('AUTH') || upper.includes('SECURITY') || upper.includes('SECRET')) {
    return 'F03_AUTH_SECURITY';
  }
  if (upper.includes('ARCHITECTURE') || upper.includes('INVARIANT') || upper.includes('BOUNDAR')) {
    return 'F04_ARCHITECTURE_INVARIANTS';
  }
  return null;
}

/**
 * Parses a repository's `CODE.md` specification into structured rules and limits.
 */
export function parseCodeSpec(markdown: string): CodeSpec {
  const spec = createDefaultCodeSpec();
  const lines = markdown.split(/\r?\n/);

  let currentSection = '';
  let forbiddenIndex = 1;
  let inCodeFence = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();

    if (line.startsWith('```')) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence || line.length === 0) {
      continue;
    }

    if (line.startsWith('# ') && spec.title === 'Default CODE.md Specification') {
      spec.title = line.slice(2).trim();
      continue;
    }

    const headingMatch = line.match(/^#{2,4}\s+(.+)$/);
    if (headingMatch) {
      currentSection = (headingMatch[1] ?? '').trim();
      continue;
    }

    const bulletMatch = line.match(/^[-*]\s+(.+)$/);
    const content = bulletMatch ? (bulletMatch[1] ?? '').trim() : line;
    const sectionLower = currentSection.toLowerCase();

    // Try key: value policy/limit directives first (only from bullet lines or top-level keys)
    const kvMatch = content.match(/^`?([A-Za-z][A-Za-z0-9 _-]{1,40})`?\s*:\s*(.+)$/);
    if (kvMatch && !sectionLower.includes('forbidden')) {
      const key = normalizeSettingKey(kvMatch[1] ?? '');
      const val = (kvMatch[2] ?? '').trim();
      if (applySetting(spec, key, val)) {
        continue;
      }
    }

    if (!bulletMatch) {
      continue;
    }

    if (sectionLower.includes('forbidden')) {
      const parsed = parseForbiddenPatternLine(content, forbiddenIndex);
      if (parsed) {
        spec.forbiddenPatterns.push(parsed);
        forbiddenIndex += 1;
      }
      continue;
    }

    if (sectionLower.includes('protected path')) {
      const cleaned = content.replace(/^`|`$/g, '').trim();
      if (cleaned.length > 0) {
        spec.protectedPaths.push(cleaned);
      }
      continue;
    }

    const axis = detectAxisHeading(currentSection);
    if (axis) {
      spec.axisRules[axis].push(content);
      continue;
    }

    if (
      sectionLower.includes('invariant') ||
      sectionLower.includes('rule') ||
      sectionLower.includes('standard')
    ) {
      spec.generalInvariants.push(content);
    }
  }

  return spec;
}

function applySetting(spec: CodeSpec, key: string, rawValue: string): boolean {
  const cleanValue = rawValue.replace(/^`|`$/g, '').trim();
  switch (key) {
    case 'maxchangedfiles':
    case 'maxfiles': {
      const parsed = Number.parseInt(cleanValue, 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        spec.maxChangedFiles = parsed;
      }
      return true;
    }
    case 'maxaddedlines':
    case 'maxlines': {
      const parsed = Number.parseInt(cleanValue, 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        spec.maxAddedLines = parsed;
      }
      return true;
    }
    case 'requiretestsforsrc':
    case 'requiretests': {
      const bool = parseBoolean(cleanValue);
      if (bool !== null) {
        spec.requireTestsForSrc = bool;
      }
      return true;
    }
    case 'requireevidenceforui':
    case 'requireuievidence':
    case 'requireplaywrightevidence': {
      const bool = parseBoolean(cleanValue);
      if (bool !== null) {
        spec.requireEvidenceForUi = bool;
      }
      return true;
    }
    case 'forbidselfapproval': {
      const bool = parseBoolean(cleanValue);
      if (bool !== null) {
        spec.forbidSelfApproval = bool;
      }
      return true;
    }
    case 'srcpathprefixes':
    case 'srcpaths': {
      const list = parseListValue(rawValue);
      if (list.length > 0) {
        spec.srcPathPrefixes = list;
      }
      return true;
    }
    case 'testpathpatterns':
    case 'testpaths': {
      const list = parseListValue(rawValue);
      if (list.length > 0) {
        spec.testPathPatterns = list;
      }
      return true;
    }
    case 'uipathpatterns':
    case 'uipaths': {
      const list = parseListValue(rawValue);
      if (list.length > 0) {
        spec.uiPathPatterns = list;
      }
      return true;
    }
    default:
      return false;
  }
}

export function formatSpecForAxis(spec: CodeSpec, axis: ReviewAxisId): string {
  const lines: string[] = [
    `Specification: ${spec.title}`,
    `Limits: maxChangedFiles=${spec.maxChangedFiles}, maxAddedLines=${spec.maxAddedLines}, requireTestsForSrc=${spec.requireTestsForSrc}, requireEvidenceForUi=${spec.requireEvidenceForUi}`,
  ];

  const axisSpecific = spec.axisRules[axis];
  if (axisSpecific.length > 0) {
    lines.push(`Rules for ${axis}:`);
    for (const rule of axisSpecific) {
      lines.push(`- ${rule}`);
    }
  }

  if (spec.generalInvariants.length > 0) {
    lines.push('General Invariants:');
    for (const inv of spec.generalInvariants) {
      lines.push(`- ${inv}`);
    }
  }

  if (spec.protectedPaths.length > 0) {
    lines.push(`Protected Paths: ${spec.protectedPaths.join(', ')}`);
  }

  const relevantForbidden = spec.forbiddenPatterns.filter(
    (fp) => !fp.axis || fp.axis === axis
  );
  if (relevantForbidden.length > 0) {
    lines.push('Forbidden Patterns:');
    for (const fp of relevantForbidden) {
      lines.push(`- [${fp.severity}] ${fp.id}: /${fp.pattern}/${fp.flags} — ${fp.message}`);
    }
  }

  return lines.join('\n');
}
