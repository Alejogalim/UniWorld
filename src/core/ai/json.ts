import { z } from 'zod';
import type { ChatMessage, JsonSchemaSpec } from './types';
import type { Logger } from '../ports';
import { looksTruncated } from './transport';

/**
 * Keywords strict structured output does not accept at most providers
 * (Anthropic/OpenAI keep to type/properties/required/items/enum). The Zod
 * schema still enforces them when the reply is parsed, so dropping them is safe.
 */
const STRICT_UNSUPPORTED = new Set([
  '$schema',
  '$id',
  'title',
  'description',
  'default',
  'examples',
  'minLength',
  'maxLength',
  'minItems',
  'maxItems',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'pattern',
  'format',
]);

/** Removes keywords providers reject and marks every object closed. */
function strictify(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(strictify);
  if (!node || typeof node !== 'object') return node;
  const source = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (STRICT_UNSUPPORTED.has(key)) continue;
    if (key === 'properties' && value && typeof value === 'object') {
      out.properties = Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([name, child]) => [
          name,
          strictify(child),
        ]),
      );
      continue;
    }
    out[key] = strictify(value);
  }
  if (out.type === 'object') out.additionalProperties = false;
  return out;
}

/**
 * The JSON Schema for a Zod schema, for providers that support structured
 * output. Returns null when the schema uses something JSON Schema cannot
 * express (a transform): the caller then falls back to `json_object`.
 */
export function jsonSchemaFor(schema: z.ZodTypeAny, name: string): JsonSchemaSpec | null {
  try {
    const json = z.toJSONSchema(schema, { io: 'output' });
    return { name, schema: strictify(json) as Record<string, unknown> };
  } catch {
    return null;
  }
}

export class AiFormatError extends Error {
  constructor(
    message: string,
    readonly raw: string,
    readonly issues?: unknown,
  ) {
    super(message);
    this.name = 'AiFormatError';
  }
}

/**
 * What a provider call returns. Plain strings keep working; a richer return
 * lets a provider pass its finish_reason through so truncation is detected
 * exactly instead of structurally.
 */
export interface CompleteReply {
  content: string;
  finishReason?: string | null;
}

/** Braces/brackets opened but never closed: the reply was cut mid-JSON. */
function looksCutOff(raw: string): boolean {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (const char of raw) {
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{' || char === '[') depth++;
    else if (char === '}' || char === ']') depth--;
  }
  return depth > 0;
}

export interface CallJsonOptions<T> {
  schema: z.ZodType<T>;
  messages: ChatMessage[];
  /**
   * Calls the model. `attempt` is 0 on the first try and increases on retries,
   * so callers can raise `max_tokens` when the first reply was truncated.
   */
  complete: (messages: ChatMessage[], attempt: number) => Promise<string | CompleteReply>;
  /** Design §8: retried once on invalid JSON. */
  retries?: number;
  logger?: Logger;
}

/** Doubles the token budget on each retry, capped so a runaway prompt can't grow forever. */
export function nextTokenBudget(base: number, attempt: number, cap = 8000): number {
  return Math.min(cap, Math.round(base * 2 ** attempt));
}

const RAW_LOG_CHARS = 500;

function rawSnippet(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '<empty reply>';
  return trimmed.slice(0, RAW_LOG_CHARS);
}

function stripFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  if (fenced?.[1]) return fenced[1].trim();
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start >= 0 && end > start) return trimmed.slice(start, end + 1);
  return trimmed;
}

/**
 * Calls the model, parses JSON, validates with Zod, and retries once with the
 * validation error fed back. A truncated reply (finish_reason=length or empty
 * content) gets a dedicated retry with a doubled token budget and the raw tail
 * fed back — instead of a plain schema-retry that would reproduce the cut-off.
 * Throws `AiFormatError` when both attempts fail.
 */
export async function callJson<T>(options: CallJsonOptions<T>): Promise<T> {
  const retries = options.retries ?? 1;
  let messages = options.messages;
  let lastRaw = '';
  let lastIssues: unknown;

  for (let attempt = 0; attempt <= retries; attempt++) {
    const reply = await options.complete(messages, attempt);
    const raw = typeof reply === 'string' ? reply : reply.content;
    lastRaw = raw;
    try {
      const parsed: unknown = JSON.parse(stripFences(raw));
      const result = options.schema.safeParse(parsed);
      if (result.success) return result.data;
      lastIssues = result.error.issues;
      options.logger?.warn?.(
        `AI JSON failed validation (attempt ${attempt + 1}): ${JSON.stringify(result.error.issues)}`,
      );
      options.logger?.error?.(`AI reply that failed validation: ${rawSnippet(raw)}`);
      messages = [
        ...messages,
        { role: 'assistant', content: raw },
        {
          role: 'user',
          content:
            'That JSON did not match the required schema. Return only corrected JSON, with no markdown or commentary. Validation errors: ' +
            JSON.stringify(result.error.issues),
        },
      ];
    } catch (error) {
      lastIssues = error instanceof Error ? error.message : String(error);
      const empty = raw.trim().length === 0;
      const finishReason = typeof reply === 'string' ? null : (reply.finishReason ?? null);
      // An empty reply is not a cut-off JSON: it gets its own feedback message.
      const truncated = !empty && (looksTruncated(raw, finishReason) || looksCutOff(raw));
      options.logger?.warn?.(
        `AI returned ${truncated ? 'a truncated reply' : empty ? 'an empty reply' : 'invalid JSON'} (attempt ${attempt + 1}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      options.logger?.error?.(`AI raw reply: ${rawSnippet(raw)}`);
      messages = [
        ...messages,
        { role: 'assistant', content: raw || '(empty)' },
        {
          role: 'user',
          content: truncated
            ? 'Your previous reply was cut off before the JSON was complete. It ended with: ' +
              `"${raw.trim().slice(-200)}". Return the whole JSON object again, more compact if needed, with no markdown or commentary.`
            : empty
              ? 'Your previous reply was empty. Return only the JSON object matching the schema, with no reasoning, markdown or commentary.'
              : 'That was not valid JSON. Return only a valid JSON object matching the schema, with no markdown fences or commentary.',
        },
      ];
    }
  }

  throw new AiFormatError('The AI did not return valid JSON after one retry.', lastRaw, lastIssues);
}
