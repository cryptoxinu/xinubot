import type { JsonObject, PersonPlace, SendTarget } from '@xinu/proto';
import type { SpaceContext } from '../../bots/space-context.ts';
import { type Reader, readAction } from '../../engine/rows.ts';
import { EffectNotApplied } from '../../engine/types.ts';
import { XinuError } from '../../errors.ts';
import { mustBeAbleTo, sendGiven, withRoomFor } from '../../outbound/effect.ts';
import type { HeldFile } from '../../outbound/senders.ts';
import { handleOf } from '../../policy/case.ts';
import { outsideName } from '../../policy/outside-name.ts';
import type { Store } from '../../store/index.ts';
import { NONE } from '../../tools/labels.ts';
import type { ToolContext, ToolResult } from '../../tools/types.ts';
import { type TargetBuilder, targetBuilder } from '../../voices/ports.ts';
import { peopleOf } from '../../voices/relations.ts';
import { statedOf } from '../../voices/stated.ts';
import type { Account } from '../../voices/types.ts';
import { VAULT_FILES } from '../files-switch.ts';
import type { ByHost, Sink } from '../use/give.ts';

export interface MessageArgs {
  to: string;
  account?: string;
  /** The words of the message. `{secret}` stands once in them, or nowhere when the file of the item goes with it. */
  text: string;
  subject?: string;
}
/** Where the value stands in the words of the bot. */
const HERE = '{secret}';
/** The kinds of account that can take one, and whether an address is one person there. */
const KINDS: Readonly<Record<string, (handle: string) => boolean>> = {
  mail: () => true,
  // A person and no channel: who reads a channel changes from one day to the next.
  slack: (handle) => /^[UW][A-Z0-9]{2,30}$/.test(handle),
  apple_messages: () => true,
};
const TEXTS = 'apple_messages';

/** Whom a message goes to, and from where. Nothing is asked of a service for it. */
export interface PlannedMessage {
  account: Account;
  builder: TargetBuilder;
  place: PersonPlace;
  args: MessageArgs;
}

export function planMessage(context: SpaceContext, args: MessageArgs, isFile: boolean): PlannedMessage {
  if (isFile && !VAULT_FILES.open)
    throw new XinuError('unsupported', 'no file of the vault goes out in this build yet');
  if (isFile && args.text.includes(HERE))
    throw new XinuError(
      'invalid_argument',
      `the file goes with the message, so ${HERE} stands nowhere in the text`,
    );
  if (!isFile && args.text.split(HERE).length !== 2)
    throw new XinuError('invalid_argument', `write ${HERE} once in the text, where the secret goes`);
  if (args.subject?.includes(HERE) === true)
    throw new XinuError('invalid_argument', 'a secret does not go into a subject');
  const handle = handleOf(args.to);
  const all = context.accounts().flatMap((a) => {
    const builder = targetBuilder(a.kind);
    return builder === null ? [] : [{ a, builder }];
  });
  const plain = (s: string): string => s.trim().toLowerCase();
  const { account: wanted } = args;
  const named =
    wanted === undefined ? all : all.filter(({ a }) => a.id === wanted || plain(a.label) === plain(wanted));
  if (named.length === 0) throw new XinuError('not_found', 'there is no such account here to send from');
  const able = named.filter(
    ({ a, builder }) =>
      (!isFile || a.kind === 'mail') && KINDS[a.kind]?.(handle) === true && builder.fits?.(handle) !== false,
  );
  const [one, ...more] = able;
  if (one === undefined)
    throw new XinuError(
      'invalid_argument',
      isFile
        ? '`to` is the mail address of one person: a file of the vault goes by mail alone'
        : '`to` is the mail address of one person, their number with its country, or their user id in Slack. Telegram and channels get no secret',
    );
  if (more.length > 0)
    throw new XinuError('ambiguous_target', 'more than one account can send this; name one', {
      accounts: able.map(({ a }) => ({ id: a.id, label: a.label })),
    });
  const { id, kind, label } = one.a;
  return {
    ...{ account: { id, kind, label }, builder: one.builder, args },
    place: { kind: 'person', account: id, handle },
  };
}

/** A message that can go, with the words that the owner reads. */
export interface ReadyMessage {
  plan: PlannedMessage;
  target: SendTarget;
  payload: Uint8Array;
}

/** It asks the service who it is, and whether a message can go there now. */
export async function readyMessage(
  store: Store,
  space: string,
  plan: PlannedMessage,
  name: string,
  /** How large the file is that goes with it. */
  file: { size: number } | null,
): Promise<ReadyMessage> {
  const { account, builder, place, args } = plan;
  const { handle } = place;
  const target = await builder.build(account, [{ kind: 'to', handle }], args.subject);
  const text = args.text.replace(HERE, () => name);
  await mustBeAbleTo(store, account.id, target, withRoomFor(bytes(text), file?.size ?? 0));
  const { mine, theirs } = store.readTx((r) => ({
    mine: nameIn(r, space, handle),
    theirs: statedOf(r, { channel: target.channel, target: target as unknown as JsonObject }, text).to?.[0]
      ?.name,
  }));
  const who = mine ?? (theirs === undefined ? null : outsideName(theirs));
  const subject = target.channel === 'mail' ? target.subject : undefined;
  const head = [
    `To: ${who === null ? `${handle} (nobody you know has this address)` : `${who} (${handle})`}`,
    `From: ${outsideName(account.label)}`,
    ...(subject === undefined || subject === '' ? [] : [`Subject: ${subject.replace(/\s+/g, ' ')}`]),
    ...(file === null ? [] : [`With the file of: ${name}`]),
  ];
  return { plan, target, payload: bytes(`${head.join('\n')}\n\n${text}`) };
}
/** One that two people of the space have is nobody's here. */
function nameIn(r: Reader, space: string, handle: string): string | null {
  const [one, ...more] = peopleOf(r, space).filter((p) => p.handles.some((h) => handleOf(h) === handle));
  return one === undefined || more.length > 0 ? null : outsideName(one.name);
}

/** The one message with the value in it. A text goes out of Xinu Host itself, so its value never comes here. */
export function messageSink(
  store: () => Store,
  { plan, target }: ReadyMessage,
  name: string,
  ctx: ToolContext,
  /** For a file: gives its bytes for what the field holds. */
  open: ((value: Uint8Array) => Promise<HeldFile>) | null,
): Sink | ByHost {
  const { account, args, place } = plan;
  const went = (): ToolResult => ({
    content: [
      {
        type: 'text',
        text: `The message went to ${place.handle}, with the ${open === null ? 'secret' : 'file'} in it.`,
      },
    ],
    ...{ origin: 'system', labels: NONE },
  });
  if (account.kind === TEXTS && target.channel === 'text')
    return { chat: target.chat, standIn: name, went: (receipt) => ({ ...went(), receipt }) };
  return async (value, sending) => {
    const file = open === null ? undefined : await open(value);
    const text =
      file === undefined
        ? args.text.replace(HERE, () => new TextDecoder('utf-8', { fatal: true }).decode(value))
        : args.text;
    const act = store().readTx((r) => readAction(r, ctx.key ?? ''));
    try {
      const receipt = await sendGiven(store(), act, {
        ...{ account: account.id, target, payload: bytes(text), signal: ctx.signal, sending },
        ...(file === undefined ? {} : { file }),
      });
      return { ...went(), receipt };
    } catch (e) {
      if (!(e instanceof EffectNotApplied)) throw e;
      return {
        content: [{ type: 'text', text: `Nothing was sent: ${e.message || 'the service did not take it'}.` }],
        ...{ origin: 'system', labels: NONE, isError: true, applied: false },
      };
    }
  };
}
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
