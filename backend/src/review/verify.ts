/**
 * A second look at one finding. With tools, the model may read and search the
 * repository for a few turns before it confirms or rejects the claim. Each turn
 * is one structured answer from `generate`, so any provider works.
 *
 * It fails open: only an explicit "reject" drops a finding. A used-up turn
 * budget or unreadable output keeps it. Rate limits and outages are thrown.
 */
import { INJECTION_GUARD } from './prompts.js';
import { runTool, type RepoSnapshot, type ToolName } from './tools.js';
import { wrapUntrustedDiff } from '../safety.js';
import { ReviewParseError } from '../errors.js';
import type { Logger } from '../logger.js';
import type { ModelProvider } from '../model/provider.js';
import type { Severity } from '../types.js';

export const MAX_TURNS = 4;
/** About 5K tokens, so one request fits an 8K tokens-a-minute limit. */
export const MAX_REQUEST_CHARS = 18_000;
const MAX_MESSAGE_CHARS = 800;
const MAX_PATCH_CHARS = 4000;
const MAX_CONTEXT_CHARS = 5000;
/** Room for the closing tags and the last instruction. */
const MARGIN = 300;

export interface VerifyInput {
  filename: string;
  line: number;
  severity: Severity;
  message: string;
  numberedPatch: string;
  /** Numbered lines of the head version around the finding. */
  context: string | null;
  snapshot: RepoSnapshot;
}

export interface Verdict {
  keep: boolean;
  reason: string;
  turns: number;
  /** The tool calls made, for the logs and the eval. */
  calls: string[];
}

export interface Verifier {
  verify(input: VerifyInput): Promise<Verdict>;
}

const VERDICTS = ['confirm', 'reject'] as const;
/**
 * What the model answers to get a tool run. Named as requests, not functions:
 * with names like "search_code", gpt-oss tries a native function call, which
 * the API rejects.
 */
const REQUESTS = { need_file: 'read_file', need_search: 'search_code', need_references: 'find_references' } satisfies Record<string, ToolName>;
type Action = keyof typeof REQUESTS | (typeof VERDICTS)[number];

function actionSchema(actions: readonly string[]) {
  return {
    type: 'object',
    properties: {
      action: { type: 'string', enum: [...actions] },
      argument: { type: 'string' },
      start_line: { type: 'integer' },
      reason: { type: 'string' },
    },
    required: ['action', 'argument', 'start_line', 'reason'],
    additionalProperties: false,
  };
}

const TOOL_HELP = `Before deciding, ask to be shown more of the repository: one request per answer, at least one and at most ${MAX_TURNS - 1}. You have no functions to call: a request is the same JSON object with one of these as "action", and the next message shows what was found.
- "need_file": "argument" is a repository path, "start_line" where to start reading.
- "need_search": "argument" is a literal string to find in every file.
- "need_references": "argument" is a function, class or variable name.
Ask for what the claim depends on and you can't see yet: the callers, the definition of what is called, the value that is assumed.`;

function systemPrompt(tools: boolean): string {
  return `You are checking one defect that another reviewer claims a pull request introduces. The claim may be wrong.
Return a JSON object. "action" is what you do now; "reason" is one sentence.
Answer "confirm" if the input or state the claim describes can really happen and then gives wrong behaviour.
Answer "reject" if the code shows it cannot happen, the behaviour is correct or intended, or the claim rests on a guess about code that does not support it.
${tools ? `\n${TOOL_HELP}\n` : ''}Set "argument" to "" and "start_line" to 1 when they don't apply.

${INJECTION_GUARD}`;
}

function cut(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n[truncated]`;
}

function claim(input: VerifyInput): string {
  return [
    `File: ${input.filename}`,
    `Claimed ${input.severity} at line ${input.line}: ${cut(input.message, MAX_MESSAGE_CHARS)}`,
    '',
    'Diff (new-file line numbers on the left):',
    cut(input.numberedPatch, MAX_PATCH_CHARS),
    '',
    input.context === null ? 'The file content is not available.' : `File content around the line (head version):\n${cut(input.context, MAX_CONTEXT_CHARS)}`,
  ].join('\n');
}

/** The claim and as many of the latest tool results as fit the request budget. */
function userPrompt(base: string, results: string[], budget: number, last: boolean): string {
  const kept: string[] = [];
  let size = base.length;
  for (const result of [...results].reverse()) {
    if (size + result.length + 2 > budget) break;
    kept.unshift(result);
    size += result.length + 2;
  }
  const body = wrapUntrustedDiff([base, ...kept].join('\n\n'));
  return last ? `${body}\n\nGive your verdict now: "confirm" or "reject".` : body;
}

interface Answer {
  action: Action;
  argument: string;
  startLine: number;
  reason: string;
}

function parse(text: string, actions: readonly string[]): Answer {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text.replace(/```(json)?/gi, '').trim()) as Record<string, unknown>;
  } catch (error) {
    throw new ReviewParseError(`verifier output is not valid JSON: ${(error as Error).message}`);
  }
  if (typeof raw?.action !== 'string' || !actions.includes(raw.action)) {
    throw new ReviewParseError(`verifier chose an unknown action: ${String(raw?.action)}`);
  }
  return {
    action: raw.action as Action,
    argument: typeof raw.argument === 'string' ? raw.argument : '',
    startLine: Number.isInteger(raw.start_line) ? (raw.start_line as number) : 1,
    reason: typeof raw.reason === 'string' ? raw.reason : '',
  };
}

export function createVerifier(
  { model, tools }: { model: string; tools: boolean },
  { provider, logger }: { provider: ModelProvider; logger: Logger },
): Verifier {
  const system = systemPrompt(tools);
  const turnLimit = tools ? MAX_TURNS : 1;

  /** One readable answer, asking a second time if the first can't be read. */
  async function ask(prompt: string, actions: readonly string[]): Promise<Answer> {
    const schema = actionSchema(actions);
    const once = async () => parse((await provider.generate({ model, system, prompt, schema, strict: !tools, temperature: 0 })).text, actions);
    try {
      return await once();
    } catch (error) {
      if (!(error instanceof ReviewParseError)) throw error;
      return once();
    }
  }

  return {
    async verify(input) {
      const base = claim(input);
      const budget = MAX_REQUEST_CHARS - system.length - MARGIN;
      const results: string[] = [];
      const calls: string[] = [];

      for (let turn = 1; turn <= turnLimit; turn += 1) {
        const last = turn === turnLimit;
        // With tools the first answer must be a lookup: left to choose, the model
        // decides from the diff alone and never looks.
        const requests = Object.keys(REQUESTS);
        const actions = last ? VERDICTS : turn === 1 ? requests : [...requests, ...VERDICTS];
        let answer: Answer;
        try {
          answer = await ask(userPrompt(base, results, budget, last), actions);
        } catch (error) {
          if (!(error instanceof ReviewParseError)) throw error;
          logger.warn({ err: error, model, file: input.filename }, 'verifier output unreadable; keeping the finding');
          return { keep: true, reason: 'unreadable verifier output', turns: turn, calls };
        }
        if (answer.action === 'confirm' || answer.action === 'reject') {
          return { keep: answer.action === 'confirm', reason: answer.reason, turns: turn, calls };
        }
        const name = REQUESTS[answer.action];
        const label = `${name} ${answer.argument}`;
        calls.push(label);
        const output = await runTool(input.snapshot, { name, argument: answer.argument, startLine: answer.startLine });
        results.push(`Result of ${cut(label, 200)}:\n${output}`);
      }
      return { keep: true, reason: 'no verdict within the turn budget', turns: turnLimit, calls };
    },
  };
}
