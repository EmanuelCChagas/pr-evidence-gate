import type { ChangedFile, DiffHunk, DiffLine } from './types.js';

function stripGitPrefix(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === '/dev/null') {
    return '/dev/null';
  }
  const unquoted =
    trimmed.startsWith('"') && trimmed.endsWith('"')
      ? trimmed.slice(1, -1)
      : trimmed;
  if (unquoted.startsWith('a/') || unquoted.startsWith('b/')) {
    return unquoted.slice(2);
  }
  return unquoted;
}

function parseDiffGitHeader(line: string): { oldPath: string; newPath: string } | null {
  // Handle quoted or unquoted paths: diff --git a/foo b/foo
  const match = line.match(/^diff --git ("a\/.+"|a\/\S+) ("b\/.+"|b\/\S+)$/);
  if (!match) {
    return null;
  }
  return {
    oldPath: stripGitPrefix(match[1] ?? ''),
    newPath: stripGitPrefix(match[2] ?? ''),
  };
}

function parseHunkHeader(
  line: string
): { oldStart: number; oldCount: number; newStart: number; newCount: number } | null {
  const match = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
  if (!match) {
    return null;
  }
  return {
    oldStart: Number.parseInt(match[1] ?? '0', 10),
    oldCount: match[2] !== undefined ? Number.parseInt(match[2], 10) : 1,
    newStart: Number.parseInt(match[3] ?? '0', 10),
    newCount: match[4] !== undefined ? Number.parseInt(match[4], 10) : 1,
  };
}

function finalizeFile(file: ChangedFile | null, out: ChangedFile[]): void {
  if (!file) {
    return;
  }
  file.path =
    file.status === 'deleted' || file.newPath === '/dev/null'
      ? file.oldPath
      : file.newPath;
  out.push(file);
}

/**
 * Parses unified `git diff` output into structured ChangedFile entries with exact line numbers.
 */
export function parseUnifiedDiff(diffText: string): ChangedFile[] {
  const lines = diffText.split(/\r?\n/);
  const files: ChangedFile[] = [];

  let currentFile: ChangedFile | null = null;
  let currentHunk: DiffHunk | null = null;
  let oldLine = 0;
  let newLine = 0;

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      finalizeFile(currentFile, files);
      currentHunk = null;
      const parsed = parseDiffGitHeader(line);
      const oldPath = parsed?.oldPath ?? '';
      const newPath = parsed?.newPath ?? '';
      currentFile = {
        oldPath,
        newPath,
        path: newPath || oldPath,
        status: 'modified',
        hunks: [],
        addedCount: 0,
        removedCount: 0,
      };
      continue;
    }

    // Support plain unified diffs that start directly with "--- " without "diff --git"
    if (!currentFile && line.startsWith('--- ')) {
      const oldPath = stripGitPrefix(line.slice(4));
      currentFile = {
        oldPath,
        newPath: oldPath,
        path: oldPath,
        status: oldPath === '/dev/null' ? 'added' : 'modified',
        hunks: [],
        addedCount: 0,
        removedCount: 0,
      };
      continue;
    }

    if (!currentFile) {
      continue;
    }

    if (line.startsWith('new file mode ')) {
      currentFile.status = 'added';
      continue;
    }
    if (line.startsWith('deleted file mode ')) {
      currentFile.status = 'deleted';
      continue;
    }
    if (line.startsWith('rename from ')) {
      currentFile.status = 'renamed';
      currentFile.oldPath = line.slice('rename from '.length).trim();
      continue;
    }
    if (line.startsWith('rename to ')) {
      currentFile.status = 'renamed';
      currentFile.newPath = line.slice('rename to '.length).trim();
      continue;
    }
    if (line.startsWith('Binary files ') && line.endsWith(' differ')) {
      currentFile.status = 'binary';
      continue;
    }

    if (!currentHunk && line.startsWith('--- ')) {
      const oldPath = stripGitPrefix(line.slice(4));
      if (oldPath === '/dev/null') {
        currentFile.status = 'added';
      } else {
        currentFile.oldPath = oldPath;
      }
      continue;
    }

    if (!currentHunk && line.startsWith('+++ ')) {
      const newPath = stripGitPrefix(line.slice(4));
      if (newPath === '/dev/null') {
        currentFile.status = 'deleted';
      } else {
        currentFile.newPath = newPath;
      }
      continue;
    }

    if (line.startsWith('@@ ')) {
      const parsedHunk = parseHunkHeader(line);
      if (parsedHunk) {
        currentHunk = {
          header: line,
          oldStart: parsedHunk.oldStart,
          oldCount: parsedHunk.oldCount,
          newStart: parsedHunk.newStart,
          newCount: parsedHunk.newCount,
          lines: [],
        };
        currentFile.hunks.push(currentHunk);
        oldLine = parsedHunk.oldStart;
        newLine = parsedHunk.newStart;
        continue;
      }
    }

    if (!currentHunk) {
      continue;
    }

    if (line === '\\ No newline at end of file') {
      continue;
    }

    if (line.startsWith('+')) {
      const diffLine: DiffLine = {
        type: 'added',
        content: line.slice(1),
        oldLineNumber: null,
        newLineNumber: newLine,
      };
      currentHunk.lines.push(diffLine);
      currentFile.addedCount += 1;
      newLine += 1;
      continue;
    }

    if (line.startsWith('-')) {
      const diffLine: DiffLine = {
        type: 'removed',
        content: line.slice(1),
        oldLineNumber: oldLine,
        newLineNumber: null,
      };
      currentHunk.lines.push(diffLine);
      currentFile.removedCount += 1;
      oldLine += 1;
      continue;
    }

    if (line.startsWith(' ') || line === '') {
      // Only treat empty string as context when we still have lines expected in the hunk.
      const remainingOld =
        currentHunk.oldStart + currentHunk.oldCount - oldLine;
      const remainingNew =
        currentHunk.newStart + currentHunk.newCount - newLine;
      if (line === '' && remainingOld <= 0 && remainingNew <= 0) {
        currentHunk = null;
        continue;
      }

      const diffLine: DiffLine = {
        type: 'context',
        content: line.startsWith(' ') ? line.slice(1) : '',
        oldLineNumber: oldLine,
        newLineNumber: newLine,
      };
      currentHunk.lines.push(diffLine);
      oldLine += 1;
      newLine += 1;
    }
  }

  finalizeFile(currentFile, files);
  return files;
}

/**
 * Formats parsed diff files with explicit line numbers for LLM or diagnostic consumption.
 */
export function formatDiffForPrompt(files: ChangedFile[], maxChars = 48_000): string {
  const chunks: string[] = [];
  let totalLength = 0;

  for (const file of files) {
    const header = `=== File: ${file.path} (${file.status}, +${file.addedCount}/-${file.removedCount}) ===`;
    const bodyLines: string[] = [header];

    for (const hunk of file.hunks) {
      bodyLines.push(hunk.header);
      for (const line of hunk.lines) {
        if (line.type === 'added') {
          bodyLines.push(`+ [L${line.newLineNumber}] ${line.content}`);
        } else if (line.type === 'removed') {
          bodyLines.push(`- [old L${line.oldLineNumber}] ${line.content}`);
        } else {
          bodyLines.push(`  [L${line.newLineNumber}] ${line.content}`);
        }
      }
    }

    const section = bodyLines.join('\n');
    if (totalLength + section.length > maxChars && chunks.length > 0) {
      chunks.push(`... [truncated remaining files after ${chunks.length} files] ...`);
      break;
    }
    chunks.push(section);
    totalLength += section.length;
  }

  return chunks.join('\n\n');
}
