import type {
  OwnerBody,
  SignedOperation,
  VaultAddAnswer,
  VaultAddRequest,
  VaultAskAnswer,
  VaultAskRequest,
  VaultChoiceRequest,
  VaultEnvelope,
  VaultEnvelopeAnswer,
  VaultGivenFile,
  VaultGivenItem,
  VaultGivenPhoto,
  VaultGivenScan,
  VaultGivenSent,
  VaultItemAnswer,
  VaultItemsAnswer,
  VaultKeysAnswer,
  VaultKeysQuery,
  VaultLocksAnswer,
  VaultLocksQuery,
  VaultLocksRequest,
  VaultWord,
  VaultWordsAnswer,
  VaultWordsQuery,
} from '@xinu/proto';
import { keyIdOf } from '@xinu/proto/keys';
import { originOf } from '@xinu/proto/origin';
import { XinuError } from '../../errors.ts';
import { SPACES } from '../../bots/names.ts';
import type { CallContext } from '../../ports.ts';
import { type RouteInput, mount } from '../../routes.ts';
import type { SqlDriver, Tx } from '../../store/index.ts';
import { asksIn, hostHas, isClosed, paperIs, wasBegun } from '../../vault/asks.ts';
import { noAddress, wanted, writeChoice } from '../../vault/choice.ts';
import type { Chosen } from '../../vault/choices.ts';
import { chip } from '../../vault/chip.ts';
import type { Taken } from '../../vault/intake.ts';
import { sentReader } from '../../connectors/shared/sent.ts';
import { mustShow, readTake, sourceOf } from '../../vault/items.ts';
import { KINDS } from '../../vault/kinds.ts';
import { VAULT_FILES } from '../../vault/files-switch.ts';
import { type Typed, withoutSecrets } from '../../vault/left-out.ts';
import { envelopeOf, listItems, readItem, sinceVersion } from '../../vault/list.ts';
import { endPhotoNotice, hasPhoto, readOff, takeOutPhoto } from '../../vault/photo.ts';
import { locksAfter, stage } from '../../vault/rekey.ts';
import { wereAlways } from '../../vault/restore.ts';
import { VAULT_SCAN } from '../../vault/scan-switch.ts';
import { sortScan } from '../../vault/scan.ts';
import { type SealedFile, sealedByDevice } from '../../vault/sealed-file.ts';
import { VAULT_SENT } from '../../vault/sent-switch.ts';
import { nameOfFile } from '../../vault/attachments.ts';
import { endOffer, openOffer } from '../../vault/sent.ts';
import { addDevice, holdersOf, lockOf, ownerKeyOf, wrapFor } from '../../vault/setup.ts';
import { claimTyped, isLost, leftUnseen, showUnseen } from '../../vault/unseen.ts';
import { chipFits, vaultChanged } from '../../vault/visibility.ts';
import { isBlind, spaceOf } from '../accept.ts';
import { asJson, type Parts } from '../parts.ts';
import { Files } from '../files.ts';
import { Visibility, hidden } from '../private.ts';
import { onCardAnswer } from '../mount.ts';
import { visibleCard } from './cards.ts';
import { ownMessage, threadIn } from './vault.ts';

type Reader = Pick<SqlDriver, 'prepare'>;

const signedAs = <K extends OwnerBody['kind']>(
  c: CallContext,
  kind: K,
): Extract<OwnerBody, { kind: K }> | undefined =>
  c.signed?.kind === kind ? (c.signed as Extract<OwnerBody, { kind: K }>) : undefined;

const cannotOpen = (): XinuError =>
  new XinuError('needs_device', 'This device cannot open the vault. Use one that approves.');
const gone = (): XinuError => new XinuError('conflict', 'This form is no longer open.');

function requireSpace(space: string): void {
  if (!(SPACES as readonly string[]).includes(space))
    throw new XinuError('invalid_argument', 'there is no such space');
}

/** The site that the owner typed, as every part here writes it. */
function siteOf(site: string): string {
  const its = originOf(site);
  if ('fault' in its) throw noAddress(its.fault);
  return its.origin;
}

/** The fields as the kind has them. Those that were left empty are not kept, and no open one holds a secret. */
function typedOf(o: VaultGivenItem): ReturnType<typeof withoutSecrets> {
  const { secret, plain } = KINDS[o.kind];
  const fields = o.fields.filter((f) => f.value.trim() !== '');
  const names = new Set(fields.map((f) => f.name));
  if (names.size !== fields.length || [...names].some((n) => !secret.includes(n) && !plain.includes(n)))
    throw new XinuError('invalid_argument', 'These fields do not fit the kind.');
  if (![...(secret.length === 0 ? plain : secret)].some((n) => names.has(n)))
    throw new XinuError('invalid_argument', 'There is nothing in the form to keep.');
  const site = o.site?.trim() ?? '';
  return withoutSecrets({
    ...{ kind: o.kind, title: o.title?.trim() ?? '', fields },
    ...(site === '' ? {} : { site: siteOf(site) }),
  });
}

/** The vault as the owner's devices list it, open it and choose for it. No answer here holds a value. */
export function mountVaultItems(p: Parts): void {
  const h = p.host;
  const { words } = p;

  const shown = (r: Reader, item: string, c: CallContext): void => {
    const seen = new Visibility(r, c.deviceId);
    mustShow(r, item, (id) => seen.thread(id));
  };
  const answer = (r: Reader, item: string, c: CallContext): VaultItemAnswer => {
    const seen = new Visibility(r, c.deviceId);
    return readItem(r, item, (id) => seen.thread(id));
  };

  mount<RouteInput, VaultItemsAnswer>('GET /vault/items', {
    handle(t, _, c) {
      const seen = new Visibility(t, c.deviceId);
      const items = listItems(t, (id) => seen.thread(id));
      const were = wereAlways(t, (id) => seen.thread(id), items);
      const [owner, lock] = [ownerKeyOf(t), lockOf(t, c.deviceId)];
      const [host, paper] = [hostHas(t, owner?.pub), paperIs(t)];
      const asks = asksIn(t).map((x) => x.deviceId);
      return {
        status: 200,
        response: {
          ...{ items, setUp: wasBegun(t), opens: lock !== null },
          ...(isClosed(t) ? { closed: true } : {}),
          ...(owner === null ? {} : { ownerPub: owner.pub }),
          ...(lock === null ? {} : { key: lock.key }),
          ...(host === null ? {} : { host }),
          ...(paper === null ? {} : { paper }),
          ...(asks.length === 0 ? {} : { asks }),
          ...(were.all.length === 0 ? {} : { wereAlways: were.all }),
          ...(were.renewed.length === 0 ? {} : { renewed: were.renewed }),
          ...(were.deviceGone.length === 0 ? {} : { deviceGone: were.deviceGone }),
          ...leftUnseen(t, c.deviceId),
        },
      };
    },
  });

  mount<RouteInput, VaultItemAnswer>('GET /vault/items/{id}', {
    handle(t, { params }, c) {
      const item = params['id'] ?? '';
      shown(t, item, c);
      return { status: 200, response: answer(t, item, c) };
    },
  });

  /** A version with what this device opens it with. */
  function openFor(t: Tx, c: CallContext, envelope: VaultEnvelope): VaultEnvelopeAnswer {
    const owner = ownerKeyOf(t);
    const ownerWrap = c.kind === 'phone' || c.kind === 'mac' ? wrapFor(t, c.deviceId) : null;
    if (owner === null || ownerWrap === null) throw cannotOpen();
    if (envelope.owner === undefined)
      throw new XinuError('vault_unavailable', 'Your Mac is still closing this item for you. Try again.');
    if (envelope.owner.key !== keyIdOf(owner.pub))
      throw new XinuError(
        'vault_unavailable',
        'Only a device that you no longer have could open this. Remove it and give the value again.',
      );
    const { item, kind } = envelope;
    h()
      .port('audit')
      .append(t, { kind: 'vault', body: { item, kind, by: c.deviceId, what: 'opened' } });
    return { envelope, ownerPub: owner.pub, ownerWrap };
  }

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
      const hostPub = prepared as string | undefined;
      const open = openFor(t, c, envelopeOf(t, item));
      return {
        status: 200,
        response: { ...open, at: sinceVersion(t, item), ...(hostPub === undefined ? {} : { hostPub }) },
      };
    },
  });

  /** What the owner had written, for "Put back" once Xinu Host has let go of the key: the device opens it itself. */
  mount<RouteInput<unknown, VaultWordsQuery>, VaultWordsAnswer>('GET /vault/items/{id}/words', {
    handle(t, { params, query }, c) {
      const item = params['id'] ?? '';
      shown(t, item, c);
      const source = sourceOf(query);
      threadIn(t, source, c.deviceId);
      const { envelope, said } = readTake(t, item, source, null);
      return { status: 200, response: { open: openFor(t, c, envelope), said } };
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

  mount<RouteInput<SignedOperation>, object>('POST /vault/show', {
    handle(t, _, c) {
      const signed = signedAs(c, 'vault_show');
      if (signed === undefined) throw new XinuError('needs_approval', 'this needs a signature');
      showUnseen(t, signed, { clock: h().clock, audit: h().port('audit') });
      p.devices.ownerActed(t, c.deviceId);
      return { status: 200, response: {} };
    },
  });

  mount<RouteInput<unknown, VaultKeysQuery>, VaultKeysAnswer>('GET /vault/keys', {
    prepare: ({ query }) => h().port('vault').keysFor(query.nonce),
    handle(t, _, c, said) {
      const [owner, lock] = [ownerKeyOf(t), lockOf(t, c.deviceId)];
      return {
        status: 200,
        response: {
          ...{ said: said as VaultWord, holders: holdersOf(t) },
          ...(owner === null || lock === null ? {} : { ownerPub: owner.pub, ownerWrap: lock.wrap }),
          ...(h().port('vault').keyWaits(t) ? { afterUpdate: true } : {}),
        },
      };
    },
  });

  mount<RouteInput<VaultAskRequest>, VaultAskAnswer>('POST /vault/ask', {
    handle(t, { body }, c) {
      return { status: 200, response: { opens: h().port('vault').ask(t, c.deviceId, body.ask) } };
    },
    after: ({ opens }, c) => (opens ? undefined : h().port('vault').letIn(c.deviceId)),
  });

  mount<RouteInput<unknown, VaultLocksQuery>, VaultLocksAnswer>('GET /vault/locks', {
    handle(t, { query }, c) {
      if (wrapFor(t, c.deviceId) === null) throw cannotOpen();
      return { status: 200, response: locksAfter(t, query.after) };
    },
  });

  mount<RouteInput<VaultLocksRequest>, object>('POST /vault/locks', {
    handle(t, { body }, c) {
      stage(t, c.deviceId, body.locks);
      return { status: 200, response: {} };
    },
  });

  mount<RouteInput<SignedOperation>, object>('POST /vault/rekey', {
    async prepare({ body }, c) {
      const signed = signedAs(c, 'vault_rekey');
      if (signed === undefined) throw new XinuError('needs_approval', 'this needs a signature');
      await h().port('vault').rekey(signed, body.authority);
    },
    handle: () => ({ status: 200, response: {} }),
    // What came in while the key changed waits to be sealed for the new one.
    after: () => h().port('vault').settle(),
  });

  mount<RouteInput<VaultChoiceRequest>, { item: string }>('POST /vault/items/{id}/choice', {
    prepare({ params, body }, c): Promise<Chosen> {
      const item = params['id'] ?? '';
      return h()
        .port('vault')
        .choose(c.deviceId, (t) => {
          shown(t, item, c);
          return wanted(t, item, body, signedAs(c, 'vault_choice'));
        });
    },
    // Xinu Host holds it, and the row does not say so.
    undo: () => h().port('vault').settleSoon(),
    handle(t, _, c, prepared) {
      const { want, held } = prepared as Chosen;
      // Without an answer of Xinu Host the row is marked as closing, and that is what the owner sees.
      if (held !== null)
        writeChoice(t, want, held, { clock: h().clock, audit: h().port('audit'), by: c.deviceId });
      p.devices.ownerActed(t, c.deviceId);
      return { status: 200, response: { item: want.item } };
    },
    present(t, { item }, c) {
      shown(t, item, c);
      return asJson(answer(t, item, c));
    },
  });

  /** What is kept for a repeat: which item, never what it is called, as that has to go when the item goes (VK-9). */
  type Added = { item: string; threadId?: string } & Pick<
    VaultAddAnswer,
    'version' | 'messageId' | 'runId' | 'leftOut' | 'isChecked'
  >;
  /** The form that asks, while it is open. */
  const formOf = (r: Reader, cardId: string, c: CallContext) => {
    const card = visibleCard(r, cardId, c.deviceId);
    if (card.kind !== 'secret_form') throw new XinuError('not_found', 'no such form');
    if (card.state !== 'open') throw gone();
    return card;
  };
  /** The message with the photo, as this device sees it while the photo is there. */
  const photoIn = (r: Reader, { messageId, blob }: VaultGivenPhoto, c: CallContext) => {
    const m = ownMessage(r, messageId, c.deviceId);
    if (!hasPhoto(m.blocks, blob)) throw new XinuError('conflict', 'This photo is no longer there.');
    return { ...m, space: spaceOf(r, m.threadId, c.deviceId) };
  };
  const placeOf = (r: Reader, { photo, space = '' }: VaultGivenScan, c: CallContext) =>
    photo === undefined ? { space, threadId: '' } : photoIn(r, photo, c);
  /** A file that this device has sealed and sent up a moment ago. */
  const fileIn = ({ blob, key, name, mediaType: type, size }: VaultGivenFile, c: CallContext): SealedFile => {
    if (!VAULT_FILES.open) throw new XinuError('unsupported', 'The vault takes no files in this build yet.');
    const { store, clock } = h();
    const isHere = store.readTx(
      (r) => new Files({ store, r, deviceId: c.deviceId, now: clock.now() }).own(blob) === 'file',
    );
    if (!isHere) return hidden('file');
    return sealedByDevice({ blob, key, name: nameOfFile(name), type, size });
  };
  const takeScan = (scan: VaultGivenScan, op: string, c: CallContext): Promise<Taken> => {
    if (!VAULT_SCAN.open) throw new XinuError('unsupported', 'The vault takes no photos in this build yet.');
    const { photo } = scan;
    const file = scan.file === undefined ? undefined : fileIn(scan.file, c);
    const isRead = scan.text.trim() !== '';
    if (!isRead && scan.file === undefined)
      throw new XinuError('invalid_argument', 'Nothing could be read there. Try with more light.');
    const typed: Typed = isRead
      ? withoutSecrets(sortScan(scan.text))
      : { kind: 'note', title: nameOfFile(scan.file?.name ?? ''), fields: [] };
    if (photo?.takeOut === true) {
      const { at, ...place } = h().store.readTx((r) => {
        const { space, threadId, at } = photoIn(r, photo, c);
        return { space, threadId, at, read: readOff(r, photo.blob) };
      });
      requireSpace(place.space);
      return words.takeOffPhoto({ ...place, op, messageId: photo.messageId, at }, typed, file);
    }
    const { space, threadId } = h().store.readTx((r) => placeOf(r, scan, c));
    requireSpace(space);
    return words.takeTyped({ space, threadId, op }, typed, file);
  };
  /** The line that offers it, as this device sees it while it is open. */
  const offerOf = (r: Reader, sent: VaultGivenSent, c: CallContext) => {
    const offer = openOffer(r, sent);
    if (offer === null || !new Visibility(r, c.deviceId).thread(offer.threadId))
      throw new XinuError('conflict', 'This is no longer offered.');
    return { ...offer, space: spaceOf(r, offer.threadId, c.deviceId) };
  };
  const takeSent = async (sent: VaultGivenSent, op: string, c: CallContext): Promise<Taken> => {
    if (!VAULT_SENT.open)
      throw new XinuError('unsupported', 'The vault keeps nothing that others sent in this build yet.');
    const { place, space, threadId } = h().store.readTx((r) => offerOf(r, sent, c));
    const read = await sentReader(place.channel)?.read({ ...place, space });
    if (read === undefined || read === null)
      throw new XinuError('not_found', 'This message is gone, or its account cannot be read now.');
    const taken = await words.takeSent({ space, threadId, op }, read);
    if (taken === null) throw new XinuError('not_found', 'There is no password in this message any more.');
    return taken;
  };
  /** `last`: what the try before this one took. */
  const take = (body: VaultAddRequest, c: CallContext, how: object = {}, last?: Taken): Promise<Taken> => {
    if (body.scan !== undefined) return takeScan(body.scan, body.clientOpId, c);
    if (body.sent !== undefined) return takeSent(body.sent, body.clientOpId, c);
    if (body.words !== undefined) {
      const { threadId, before, secret, after } = body.words;
      if (secret.trim() === '') throw new XinuError('invalid_argument', 'There is nothing to keep.');
      const hidden = { start: before.length, end: before.length + secret.length };
      const blocks = [{ type: 'text' as const, text: before + secret + after, inputKind: 'typed' as const }];
      return words.takeInOrder(c, { threadId, blocks, op: body.clientOpId }, { ...how, hidden }, last);
    }
    const given = body.item as VaultGivenItem;
    const { space, threadId } = h().store.readTx((r) => {
      if (given.cardId === undefined) return { space: given.space ?? '', threadId: '' };
      const card = formOf(r, given.cardId, c);
      if (card.body.itemKind !== given.kind)
        throw new XinuError('invalid_argument', 'the form asks for another kind');
      return { space: spaceOf(r, card.threadId, c.deviceId), threadId: card.threadId };
    });
    requireSpace(space);
    return words.takeTyped({ space, threadId, op: body.clientOpId }, typedOf(given));
  };
  /** Keeps what stood on a photo, and takes the photo out where the owner wants that, in one step. */
  const keepScan = (t: Tx, scan: VaultGivenScan, taken: Taken, c: CallContext): Omit<Added, 'leftOut'> => {
    const { photo } = scan;
    const [its] = words.write(t, c, placeOf(t, scan, c).space, taken);
    const saved = taken.items[0];
    if (its === undefined || saved === undefined) throw new XinuError('tool_failed', 'nothing was kept');
    if (photo?.takeOut === true) {
      takeOutPhoto(t, {
        ...{ messageId: photo.messageId, blob: photo.blob, item: its.item, blobs: h().port('blobs') },
        blocks: photoIn(t, photo, c).blocks,
      });
      words.notePhoto(t, photo.messageId, taken);
    }
    if (photo !== undefined) endPhotoNotice(t, photo, c.deviceId);
    vaultChanged(t, its, saved.version);
    const isChecked = scan.text.trim() !== '' && sortScan(scan.text).isChecked;
    return { item: its.item, version: saved.version, isChecked };
  };
  /** Keeps what somebody else sent, and ends the line that offered it, in one step. */
  const keepSent = (t: Tx, sent: VaultGivenSent, taken: Taken, c: CallContext): Omit<Added, 'leftOut'> => {
    const offer = offerOf(t, sent, c);
    const chips = words.write(t, c, offer.space, taken);
    const [its] = chips;
    const saved = taken.items[0];
    if (its === undefined || saved === undefined) throw new XinuError('tool_failed', 'nothing was kept');
    endOffer(t, offer, chips, c.deviceId);
    chips.forEach((x, i) => vaultChanged(t, x, taken.items[i]?.version ?? 1));
    return { item: its.item, version: saved.version };
  };
  mount<RouteInput<VaultAddRequest>, Added>('POST /secrets/vault', {
    prepare: async ({ body }, c) => take(body, c),
    undo: (prepared, _, again) => words.undo(prepared as Taken | undefined, again),
    again(e, { body }, c, prepared) {
      const last = prepared as Taken | undefined;
      const how = words.retry(e, last);
      return how === null ? null : take(body, c, how, last);
    },
    handle(t, { body }, c, prepared) {
      const taken = prepared as Taken;
      const blind = isBlind(taken);
      if (body.scan !== undefined) {
        const response = keepScan(t, body.scan, taken, c);
        p.devices.ownerActed(t, c.deviceId);
        return { status: 200, response, blind };
      }
      if (body.sent !== undefined) {
        const response = keepSent(t, body.sent, taken, c);
        p.devices.ownerActed(t, c.deviceId);
        return { status: 200, response, blind };
      }
      if (body.words !== undefined) {
        const { threadId } = body.words;
        const { messageId, runId } = words.accept(t, c, { threadId, clientOpId: body.clientOpId }, taken);
        const its = taken.items.find((i) => chip(t, i.item) !== null);
        if (its === undefined) throw new XinuError('tool_failed', 'nothing was kept');
        return {
          status: 200,
          response: { item: its.item, version: its.version, messageId, runId, threadId },
          blind,
        };
      }
      const given = body.item as VaultGivenItem;
      const card = given.cardId === undefined ? null : formOf(t, given.cardId, c);
      const space = card === null ? (given.space ?? '') : spaceOf(t, card.threadId, c.deviceId);
      const [its] = words.write(t, c, space, taken);
      const saved = taken.items[0];
      if (its === undefined || saved === undefined || saved.item !== its.item)
        throw new XinuError('tool_failed', 'nothing was kept');
      const { title, leftOut } = typedOf(given);
      if (title !== '') t.prepare("UPDATE vault_items SET title_by = 'owner' WHERE id = ?").run([its.item]);
      if (card !== null) {
        words.note(t, { cardId: card.id }, card.threadId, taken);
        t.updateCard(card.id, {
          body: chipFits(t, its.item, card.threadId) ? { ...card.body, saved: its } : card.body,
          ...{ state: 'resolved', resolvedBy: c.deviceId },
        });
      } else {
        claimTyped(t, its.item, h().clock.now());
        vaultChanged(t, its, saved.version);
      }
      p.devices.ownerActed(t, c.deviceId);
      return {
        status: 200,
        response: {
          item: its.item,
          version: saved.version,
          ...(leftOut.length === 0 ? {} : { leftOut }),
          ...(card === null ? {} : { threadId: card.threadId }),
        },
        blind,
      };
    },
    after(r) {
      if (r.threadId !== undefined) h().port('engine').notify(r.threadId);
    },
    present(t, { item, version, messageId, runId, leftOut, isChecked }, c) {
      const its = chip(t, item);
      if (its === null) throw new XinuError('not_found', 'This was removed from the vault since.');
      // It is saved, whether or not this device may know what the item looks like now.
      const isShown = new Visibility(t, c.deviceId).vault(item);
      return asJson({
        ...(isShown ? { chip: its } : isLost(t, item) ? { unseen: true } : {}),
        ...(version === undefined ? {} : { version }),
        ...(messageId === undefined ? {} : { messageId }),
        ...(runId === undefined ? {} : { runId }),
        ...(leftOut === undefined ? {} : { leftOut }),
        ...(isChecked === undefined ? {} : { isChecked }),
      });
    },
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
