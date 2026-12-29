import type { CanonicalMessage, ContentBlock, SystemBlock, ToolSchema } from '../models/types.ts';
import type { Prefix } from './types.ts';

const BYTES_PER_TOKEN = 3.5;
/** What the largest picture costs at the providers that say so. */
export const IMAGE_TOKENS = 5_000;

const bytesOf = (s: string): number => Buffer.byteLength(s, 'utf8');
const tokensOf = (bytes: number): number => Math.ceil(bytes / BYTES_PER_TOKEN);

/** The one estimate of the size of a text (R-072). `ratio` is what the last answer said against the estimate for it. */
export const textTokens = (text: string, ratio = 1): number => Math.ceil(tokensOf(bytesOf(text)) * ratio);
/** The most bytes of text that stay within so many tokens. */
export const bytesFor = (tokens: number, ratio = 1): number =>
  Math.max(0, Math.floor((tokens / ratio) * BYTES_PER_TOKEN));

export function blockTokens(b: ContentBlock): number {
  switch (b.type) {
    case 'text':
      return tokensOf(bytesOf(b.text));
    case 'image':
      return IMAGE_TOKENS;
    case 'tool_call':
      return tokensOf(bytesOf(b.id) + bytesOf(b.name) + bytesOf(JSON.stringify(b.args)));
    case 'tool_result':
      return tokensOf(bytesOf(b.callId)) + b.content.reduce((n, c) => n + blockTokens(c), 0);
    case 'provider_state':
      return tokensOf(bytesOf(b.data));
  }
}
export const messageTokens = (messages: readonly CanonicalMessage[]): number =>
  messages.reduce((n, m) => n + m.content.reduce((k, b) => k + blockTokens(b), 0), 0);

/** What the fixed part of a session's requests takes. */
export const prefixTokens = (p: Pick<Prefix, 'tokens'>): number =>
  Object.values(p.tokens).reduce((n, t) => n + t, 0);

export const toolTokens = (tools: readonly ToolSchema[]): number =>
  tools.length === 0 ? 0 : tokensOf(bytesOf(JSON.stringify(tools)));
export const systemTokens = (system: readonly SystemBlock[]): number =>
  system.reduce((n, s) => n + tokensOf(bytesOf(s.text)), 0);
