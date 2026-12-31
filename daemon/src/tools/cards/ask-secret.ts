import type { Json, Labels, SecretFormCard, VaultKind } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { Store, Tx } from '../../store/index.ts';
import { standIn } from '../../vault/chip.ts';
import { KINDS, isSecretField } from '../../vault/kinds.ts';
import { facts, wordsOnly } from '../files/parts.ts';
import { cardOf } from '../outcome.ts';
import type { Tool, ToolResult, WaitEnd } from '../types.ts';
import { forAnswer, notAsked } from './answer-time.ts';

interface SecretArgs {
  kind: VaultKind;
  fields?: string[];
  why: string;
  /** Not one of those that the answer `not_asked` has named. */
  another?: boolean;
}
/** Forms of one run, once the owner has said "Not now" to one of them (VK-12). */
const FORMS_AFTER_NO = 2;
/** What a form asks for when the bot names no field. */
const USUAL: Partial<Record<VaultKind, readonly string[]>> = {
  login: ['user', 'password'],
  card: ['number', 'expiry', 'code'],
};

/** What closes a quotation, or looks as if it did: one such mark, or two that stand for a single quote. */
const CLOSES =
  /['‘’‚‛′`´ʹʼ]*["“”„‟«»‹›〝〞〟＂❝❞″‶ʺˮ˝״]['‘’‚‛′`´ʹʼ"“”„‟«»‹›〝〞〟＂❝❞″‶ʺˮ˝״]*|['‘’‚‛′`´ʹʼ]{2,}/gu;
/**
 * The reason of a bot, as it stands between quotation marks. It cannot end them itself, or what follows would read as if
 * it were ours (VK-12). `VaultWords.asks` in the apps does the same.
 */
export const insideQuotes = (why: string): string =>
  why.replaceAll(CLOSES, '’').replaceAll(/\s+/gu, ' ').trim();

/** Asking again with other words is no way around "Not now". */
function checkForms(t: Pick<Tx, 'prepare'>, runId: string): void {
  const { forms, declined } =
    t
      .prepare(
        `SELECT count(*) AS forms, count(*) FILTER (WHERE state = 'resolved' AND json_extract(body, '$.saved') IS NULL)
           AS declined FROM cards WHERE run_id = ? AND kind = 'secret_form' AND json_extract(body, '$.once') IS NULL`,
      )
      .get([runId]) ?? {};
  if (Number(declined) > 0 && Number(forms) >= FORMS_AFTER_NO)
    throw new XinuError(
      'policy_blocked',
      'The owner has said no to your form. Go on without it, or say what you cannot do.',
    );
}

/**
 * Asks the owner to type a secret into masked fields. What they type goes to the vault from their device, so neither the
 * run nor a model ever has it: the answer is the stand-in of the item (rules 25 and 26 of the vault's screens).
 */
export function askSecretTool(o: { store: () => Store; labels: (threadId: string) => Labels }): Tool {
  return {
    name: 'ask_secret',
    description:
      'Ask the owner to type a password, card number, code or other secret into a masked form. It goes into their vault. You never see it: you get its stand-in. Never ask for a secret in a message or a question. `why` is one short sentence for the owner.',
    load: 'deferred',
    operations: {
      ask: {
        effect: 'internal_write',
        deletes: false,
        labels: { readsPrivate: false, returnsUntrusted: false },
        schema: {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: Object.keys(KINDS) },
            fields: {
              ...{ type: 'array', minItems: 1, maxItems: 6, uniqueItems: true },
              items: { type: 'string', minLength: 1, maxLength: 64 },
            },
            why: { type: 'string', minLength: 1, maxLength: 200 },
            another: { type: 'boolean' },
          },
          required: ['kind', 'why'],
          additionalProperties: false,
        },
      },
    },
    run(_, args, ctx): Promise<ToolResult> {
      const { kind, fields, why: given, another } = args as SecretArgs;
      const why = insideQuotes(given);
      const { secret, plain } = KINDS[kind];
      const known = [...plain, ...secret];
      const names = fields ?? USUAL[kind] ?? [secret[0] ?? plain[0] ?? 'text'];
      const other = names.find((n) => !known.includes(n));
      if (other !== undefined)
        throw new XinuError('invalid_argument', `a ${kind} has the fields ${known.join(', ')}, not ${other}`);
      if (secret.length > 0 && !names.some((n) => secret.includes(n)))
        throw new XinuError('invalid_argument', 'the form asks for no secret; use ask_owner');
      const body: SecretFormCard = {
        ...{ itemKind: kind, why, bot: ctx.bot },
        fields: names.map((name) => ({ name, secret: isSecretField(kind, name) })),
        ...(o.labels(ctx.threadId).untrusted ? { outside: true } : {}),
      };
      const no = notAsked(o.store(), ctx, {
        kind: 'secret_form',
        words: why,
        body: body as unknown as Json,
        another,
      });
      if (no !== null) return Promise.resolve(no);
      const cardId = ctx.cards.create('secret_form', (t) => {
        checkForms(t, ctx.runId);
        return {
          body: body as unknown as Json,
          // For an app that does not know the form yet. The words of the bot stand as its words.
          fallback: `Your bot asks for something secret: “${why}” Update the Xinu app to answer, or do it on another device.`,
        };
      });
      return Promise.resolve({
        ...{ origin: 'system', content: facts({ cardId, status: 'waiting' }) },
        wait: forAnswer(cardId),
      });
    },
    resume(_, __, ___, { by, wait }: WaitEnd): Promise<ToolResult> {
      const card = o.store().tx((t) => {
        const row = t
          .prepare(
            "SELECT id, state, body FROM cards WHERE id = ? AND kind = 'secret_form' AND json_extract(body, '$.once') IS NULL",
          )
          .get([cardOf(wait) ?? '']);
        if (row === undefined) return null;
        const open = row['state'] === 'open';
        if (open) t.updateCard(String(row['id']), { state: by === 'expired' ? 'expired' : 'superseded' });
        return { id: String(row['id']), open, body: JSON.parse(String(row['body'])) as SecretFormCard };
      });
      const cardId = card?.id ?? null;
      const say = (status: string, more: Record<string, Json> = {}): Promise<ToolResult> =>
        Promise.resolve({ origin: 'system', content: facts({ cardId, status, ...more }) });
      const saved = card?.body.saved;
      if (saved !== undefined)
        return say('saved', { item: saved.item, shown: standIn(saved.kind, saved.title, saved.hint) });
      if (card !== null && !card.open) return say('declined');
      if (by === 'expired') return say('expired');
      return say('cancelled');
    },
    facts: (_, args) => Promise.resolve(wordsOnly(args)),
    summary: () => 'Asking you for something to keep in the vault',
  };
}
