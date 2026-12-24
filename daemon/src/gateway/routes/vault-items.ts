import type {
  OwnerBody,
  SignedOperation,
  VaultAddAnswer,
  VaultAddRequest,
  VaultChoiceRequest,
  VaultChooseResult,
  VaultEnvelopeAnswer,
  VaultGivenItem,
  VaultItemAnswer,
  VaultItemsAnswer,
} from '@xinu/proto';
import { fault } from '../../engine/fault.ts';
import { XinuError } from '../../errors.ts';
import { SPACES } from '../../bots/names.ts';
import type { CallContext } from '../../ports.ts';
import { type RouteInput, mount } from '../../routes.ts';
import type { SqlDriver } from '../../store/index.ts';
import { type Wanted, noteNarrower, wanted, writeChoice } from '../../vault/choice.ts';
import { chip } from '../../vault/chip.ts';
import type { Taken, Typed } from '../../vault/intake.ts';
import { mustShow } from '../../vault/items.ts';
import { KINDS } from '../../vault/kinds.ts';
import { envelopeOf, listItems, readItem } from '../../vault/list.ts';
import { addDevice, ownerKeyOf, wrapFor } from '../../vault/setup.ts';
import { isBlind, spaceOf } from '../accept.ts';
import { asJson, type Parts } from '../parts.ts';
import { Visibility } from '../private.ts';
import { onCardAnswer } from '../mount.ts';
import { visibleCard } from './cards.ts';

type Reader = Pick<SqlDriver, 'prepare'>;

const signedAs = <K extends OwnerBody['kind']>(
  c: CallContext,
  kind: K,
): Extract<OwnerBody, { kind: K }> | undefined =>
  c.signed?.kind === kind ? (c.signed as Extract<OwnerBody, { kind: K }>) : undefined;

const gone = (): XinuError => new XinuError('conflict', 'This form is no longer open.');

/** The site that the owner typed, as an origin: `shop.example` is `https://shop.example`. */
function originOf(site: string): string {
  const url = URL.parse(/^[a-z][a-z\d+.-]*:/i.test(site) ? site : `https://${site}`);
  if (url === null || !['http:', 'https:'].includes(url.protocol) || !url.hostname.includes('.'))
    throw new XinuError('invalid_argument', 'This is no address of a site. Write it like shop.example.');
  return url.origin;
}

/** The fields as the kind has them. Those that were left empty are not kept. */
function typedOf(o: VaultGivenItem): Typed {
  const { secret, plain } = KINDS[o.kind];
  const fields = o.fields.filter((f) => f.value.trim() !== '');
  const names = new Set(fields.map((f) => f.name));
  if (names.size !== fields.length || [...names].some((n) => !secret.includes(n) && !plain.includes(n)))
    throw new XinuError('invalid_argument', 'These fields do not fit the kind.');
  if (![...(secret.length === 0 ? plain : secret)].some((n) => names.has(n)))
    throw new XinuError('invalid_argument', 'There is nothing in the form to keep.');
  const site = o.site?.trim() ?? '';
  return {
    ...{ kind: o.kind, title: o.title?.trim() ?? '', fields },
    ...(site === '' ? {} : { site: originOf(site) }),
  };
}

/** The vault as the owner's devices list it, open it and choose for it. No answer here holds a value. */
export function mountVaultItems(p: Parts): void {
  const h = p.host;
  const { words } = p;

  const shown = (r: Reader, item: string, c: CallContext): void => {
    const seen = new Visibility(r, c.deviceId);
    mustShow(r, item, (id) => seen.thread(id));
  };
  const answer = (r: Reader, item: string): VaultItemAnswer => ({ item: readItem(r, item), log: [] });

  mount<RouteInput, VaultItemsAnswer>('GET /vault/items', {
    handle(t, _, c) {
      const seen = new Visibility(t, c.deviceId);
      const items = listItems(t, (id) => seen.thread(id));
      const opens = wrapFor(t, c.deviceId) !== null;
      return { status: 200, response: { items, setUp: ownerKeyOf(t) !== null, opens } };
    },
  });

  mount<RouteInput, VaultItemAnswer>('GET /vault/items/{id}', {
    handle(t, { params }, c) {
      const item = params['id'] ?? '';
      shown(t, item, c);
      return { status: 200, response: answer(t, item) };
    },
  });

  mount<RouteInput, VaultEnvelopeAnswer>('GET /vault/items/{id}/envelope', {
    /** The device needs the key of the Mac only for "Always", so showing works while Xinu Host does not answer. */
    async prepare(): Promise<string | undefined> {
      const helper = h().optional('helper');
      return helper?.call('vault.keys', {}).then(
        (keys) => keys.hostPub,
        () => undefined,
      );
    },
    handle(t, { params }, c, prepared) {
      const item = params['id'] ?? '';
      shown(t, item, c);
      const owner = ownerKeyOf(t);
      const ownerWrap = c.kind === 'phone' || c.kind === 'mac' ? wrapFor(t, c.deviceId) : null;
      if (owner === null || ownerWrap === null)
        throw new XinuError('needs_device', 'This device cannot open the vault. Use one that approves.');
      const envelope = envelopeOf(t, item);
      if (envelope.owner === undefined)
        throw new XinuError('vault_unavailable', 'Your Mac is still closing this item for you. Try again.');
      h()
        .port('audit')
        .append(t, { kind: 'vault', body: { item, kind: envelope.kind, by: c.deviceId, what: 'opened' } });
      const hostPub = prepared as string | undefined;
      return {
        status: 200,
        response: { envelope, ownerPub: owner.pub, ownerWrap, ...(hostPub === undefined ? {} : { hostPub }) },
      };
    },
  });

  mount<RouteInput<SignedOperation>, object>('POST /vault/setup', {
    async prepare({ body }, c) {
      const signed = signedAs(c, 'vault_setup');
      if (signed === undefined) throw new XinuError('needs_approval', 'this needs a signature');
      await h().port('vault').setUp(signed, body.authority);
    },
    handle: () => ({ status: 200, response: {} }),
    after: () => h().port('vault').settle(),
  });

  mount<RouteInput<SignedOperation>, object>('POST /vault/device', {
    handle(t, _, c) {
      const signed = signedAs(c, 'vault_device');
      if (signed === undefined) throw new XinuError('needs_approval', 'this needs a signature');
      addDevice(t, signed, { clock: h().clock, audit: h().port('audit') });
      return { status: 200, response: {} };
    },
  });

  type Chosen = { want: Wanted; held: VaultChooseResult };
  mount<RouteInput<VaultChoiceRequest>, { item: string }>('POST /vault/items/{id}/choice', {
    async prepare({ params, body }, c): Promise<Chosen> {
      const item = params['id'] ?? '';
      const helper = h().optional('helper');
      if (helper === null)
        throw new XinuError('vault_unavailable', 'The vault on your Mac does not answer. Try again later.');
      const want = h().store.tx((t) => {
        shown(t, item, c);
        const want = wanted(t, item, body, signedAs(c, 'vault_choice'));
        noteNarrower(t, want);
        return want;
      });
      FAULT: fault('vault.choice_noted');
      const held = await helper.call('vault.choose', want.call);
      FAULT: fault('vault.choice_held');
      return { want, held };
    },
    handle(t, _, c, prepared) {
      const { want, held } = prepared as Chosen;
      writeChoice(t, want, held, { clock: h().clock, audit: h().port('audit'), by: c.deviceId });
      p.devices.ownerActed(t, c.deviceId);
      return { status: 200, response: { item: want.item } };
    },
    present: (t, { item }) => asJson(answer(t, item)),
  });

  type Added = VaultAddAnswer & { threadId?: string };
  /** The form that asks, while it is open. */
  const formOf = (r: Reader, cardId: string, c: CallContext) => {
    const card = visibleCard(r, cardId, c.deviceId);
    if (card.kind !== 'secret_form') throw new XinuError('not_found', 'no such form');
    if (card.state !== 'open') throw gone();
    return card;
  };
  const take = (body: VaultAddRequest, c: CallContext, how: object = {}): Promise<Taken> => {
    if (body.words !== undefined) {
      const { threadId, before, secret, after } = body.words;
      if (secret.trim() === '') throw new XinuError('invalid_argument', 'There is nothing to keep.');
      const hidden = { start: before.length, end: before.length + secret.length };
      const blocks = [{ type: 'text' as const, text: before + secret + after, inputKind: 'typed' as const }];
      return words.take(c, { threadId, blocks, op: body.clientOpId }, { ...how, hidden });
    }
    const given = body.item as VaultGivenItem;
    const { space, threadId } = h().store.readTx((r) => {
      if (given.cardId === undefined) return { space: given.space ?? '', threadId: '' };
      const card = formOf(r, given.cardId, c);
      if (card.body.itemKind !== given.kind)
        throw new XinuError('invalid_argument', 'the form asks for another kind');
      return { space: spaceOf(r, card.threadId, c.deviceId), threadId: card.threadId };
    });
    if (!(SPACES as readonly string[]).includes(space))
      throw new XinuError('invalid_argument', 'there is no such space');
    return words.takeTyped({ space, threadId, op: body.clientOpId }, typedOf(given));
  };
  mount<RouteInput<VaultAddRequest>, Added>('POST /secrets/vault', {
    prepare: async ({ body }, c) => take(body, c),
    undo: (prepared) => words.undo(prepared as Taken | undefined),
    again(e, { body }, c, prepared) {
      const how = words.retry(e, prepared as Taken | undefined);
      return how === null ? null : take(body, c, how);
    },
    handle(t, { body }, c, prepared) {
      const taken = prepared as Taken;
      const blind = isBlind(taken);
      if (body.words !== undefined) {
        const { threadId } = body.words;
        const { messageId, runId } = words.accept(t, c, { threadId, clientOpId: body.clientOpId }, taken);
        const its = taken.items.map((i) => chip(t, i.item)).find((x) => x !== null);
        if (its === undefined || its === null) throw new XinuError('tool_failed', 'nothing was kept');
        return { status: 200, response: { chip: its, messageId, runId, threadId }, blind };
      }
      const given = body.item as VaultGivenItem;
      const card = given.cardId === undefined ? null : formOf(t, given.cardId, c);
      const space = card === null ? (given.space ?? '') : spaceOf(t, card.threadId, c.deviceId);
      const [its] = words.write(t, space, taken);
      if (its === undefined) throw new XinuError('tool_failed', 'nothing was kept');
      if ((given.title ?? '').trim() !== '')
        t.prepare("UPDATE vault_items SET title_by = 'owner' WHERE id = ?").run([its.item]);
      if (card !== null) {
        words.note(t, { cardId: card.id }, card.threadId, taken);
        t.updateCard(card.id, {
          body: { ...card.body, saved: its },
          ...{ state: 'resolved', resolvedBy: c.deviceId },
        });
      } else
        t.append({ type: 'vault.changed', payload: { chip: its, version: taken.items[0]?.version ?? 1 } });
      p.devices.ownerActed(t, c.deviceId);
      return {
        status: 200,
        response: { chip: its, ...(card === null ? {} : { threadId: card.threadId }) },
        blind,
      };
    },
    after(r) {
      if (r.threadId !== undefined) h().port('engine').notify(r.threadId);
    },
    present: (_, { chip, messageId, runId }) =>
      asJson({
        chip,
        ...(messageId === undefined ? {} : { messageId }),
        ...(runId === undefined ? {} : { runId }),
      }),
  });

  /** "Not now". What is typed never comes this way. */
  onCardAnswer('secret_form', (_, __, answered) => {
    const isNo =
      typeof answered === 'object' &&
      answered !== null &&
      JSON.stringify(answered) === '{"action":"decline"}';
    if (!isNo) throw new XinuError('invalid_argument', 'what is typed into this form goes to the vault');
    return 'final';
  });
}
