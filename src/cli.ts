#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  AnthropicReviewer,
  HeuristicRuleReviewer,
  OpenAICompatibleReviewer,
} from './axes.js';
import { renderMarkdownReport } from './markdownReport.js';
import { runPrReview } from './orchestrator.js';
import type { ReviewerProvider } from './types.js';

export type OutputFormat = 'markdown' | 'json';
export type ProviderKind = 'heuristic' | 'anthropic' | 'openai';

export interface ParsedCliArgs {
  command: 'review' | 'help';
  diffPath?: string;
  specPath?: string;
  evidenceDir?: string;
  format: OutputFormat;
  provider: ProviderKind;
  modelId?: string;
  implementerModel?: string;
  enforce: boolean;
}

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

const HELP_TEXT = `pr-evidence-gate — Normative multi-agent PR reviewer & Playwright E2E evidence gate

Usage:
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
  -h, --help                   Show this help message
`;

export function parseCliArgs(argv: string[]): ParsedCliArgs {
  if (argv.length === 0 || argv.includes('--help') || argv.includes('-h')) {
    return {
      command: 'help',
      format: 'markdown',
      provider: 'heuristic',
      enforce: false,
    };
  }

  const commandToken = argv[0];
  if (commandToken !== 'review') {
    throw new Error(`Unknown command "${commandToken}". Expected "review" or "--help".`);
  }

  const parsed: ParsedCliArgs = {
    command: 'review',
    format: 'markdown',
    provider: 'heuristic',
    enforce: false,
  };

  for (let i = 1; i < argv.length; i += 1) {
    const flag = argv[i];
    if (!flag) {
      continue;
    }

    if (flag === '--enforce') {
      parsed.enforce = true;
      continue;
    }

    const nextValue = argv[i + 1];
    const requireValue = (): string => {
      if (!nextValue || nextValue.startsWith('-')) {
        throw new Error(`Missing value for option ${flag}`);
      }
      i += 1;
      return nextValue;
    };

    switch (flag) {
      case '--diff':
        parsed.diffPath = requireValue();
        break;
      case '--spec':
        parsed.specPath = requireValue();
        break;
      case '--evidence':
        parsed.evidenceDir = requireValue();
        break;
      case '--format': {
        const val = requireValue();
        if (val !== 'markdown' && val !== 'json') {
          throw new Error(`Invalid --format "${val}". Expected "markdown" or "json".`);
        }
        parsed.format = val;
        break;
      }
      case '--provider': {
        const val = requireValue();
        if (val !== 'heuristic' && val !== 'anthropic' && val !== 'openai') {
          throw new Error(
            `Invalid --provider "${val}". Expected "heuristic", "anthropic", or "openai".`
          );
        }
        parsed.provider = val;
        break;
      }
      case '--model':
        parsed.modelId = requireValue();
        break;
      case '--implementer-model':
        parsed.implementerModel = requireValue();
        break;
      default:
        throw new Error(`Unknown option "${flag}". Run with --help for usage.`);
    }
  }

  if (!parsed.diffPath) {
    throw new Error('Missing required option --diff <file>.');
  }
  if (!parsed.specPath) {
    throw new Error('Missing required option --spec <CODE.md>.');
  }

  return parsed;
}

function createProvider(kind: ProviderKind, modelId?: string): ReviewerProvider {
  switch (kind) {
    case 'heuristic':
      return new HeuristicRuleReviewer();
    case 'anthropic':
      return new AnthropicReviewer({ modelId });
    case 'openai':
      return new OpenAICompatibleReviewer({ modelId });
  }
}

export async function runCli(
  argv: string[],
  io: CliIo = {
    stdout: (text) => process.stdout.write(`${text}\n`),
    stderr: (text) => process.stderr.write(`${text}\n`),
  }
): Promise<number> {
  let args: ParsedCliArgs;
  try {
    args = parseCliArgs(argv);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    io.stderr(`Error: ${msg}`);
    return 2;
  }

  if (args.command === 'help') {
    io.stdout(HELP_TEXT.trimEnd());
    return 0;
  }

  try {
    const [diffText, specMarkdown] = await Promise.all([
      readFile(args.diffPath!, 'utf8'),
      readFile(args.specPath!, 'utf8'),
    ]);

    const provider = createProvider(args.provider, args.modelId);
    const result = await runPrReview({
      diffText,
      specMarkdown,
      evidenceDir: args.evidenceDir,
      provider,
      implementerModel: args.implementerModel,
    });

    if (args.format === 'json') {
      io.stdout(JSON.stringify(result, null, 2));
    } else {
      io.stdout(renderMarkdownReport(result));
    }

    if (args.enforce && result.verdict === 'REQUEST_CHANGES') {
      return 1;
    }
    return 0;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    io.stderr(`Error: ${msg}`);
    return 2;
  }
}

function isExecutedDirectly(): boolean {
  if (!process.argv[1]) {
    return false;
  }
  try {
    const entryPath = realpathSync(process.argv[1]);
    const selfPath = realpathSync(fileURLToPath(import.meta.url));
    return entryPath === selfPath;
  } catch {
    return false;
  }
}

if (isExecutedDirectly()) {
  runCli(process.argv.slice(2)).then((exitCode) => {
    process.exitCode = exitCode;
  });
}
