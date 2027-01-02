import type { OwnerStateEntry, StatePut, StatePutAnswer, UnsentText } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import { validateReadMark, validateRoster, validateUnsentText } from '@xinu/proto/validators';
import { XinuError } from '../errors.ts';
import type { Clock, Redactor } from '../ports.ts';
import { type OwnerStateRow, type Store, type Tx, stateAsStored } from '../store/index.ts';
import { earlier } from '../vault/earlier.ts';
import { staysOnDevice } from '../vault/short.ts';
import { Files } from './files.ts';
import { Visibility, hidden } from './private.ts';

const MAX_ROSTER = 64 * 1024;

export const stateEntry = (r: OwnerStateRow): OwnerStateEntry => ({ ...r });

const wrong = (): never => {
  throw new XinuError('invalid_argument', 'the value does not fit the key');
};

/** `PUT /state/{key}` (rule 32), in one transaction with the row it was decided on. */
export function putOwnerState(
  o: { store: Store; clock: Clock; redactor: Pick<Redactor, 'isKept'>; t: Tx; deviceId: string },
  key: string,
  put: StatePut,
): StatePutAnswer {
  const { store, t, deviceId } = o;
  const [form = '', threadId] = key.split(':');
  if (threadId === undefined ? form !== 'roster' : form !== 'read' && form !== 'unsent') {
    throw new XinuError('invalid_argument', 'no such key of owner state');
  }
  const seen = new Visibility(t, deviceId);
  if (threadId !== undefined) {
    const there = t.prepare('SELECT 1 FROM threads WHERE id = ?').get([threadId]);
    if (there === undefined || !seen.thread(threadId)) hidden('thread');
  }
  const old = store.ownerState({ key })[0];
  const stateSeq = store.stateHead();
  const answer = (r: OwnerStateRow | undefined): StatePutAnswer => ({
    ...{ rev: r?.rev ?? 0, stateSeq: r?.stateSeq ?? stateSeq, value: r?.value ?? null },
  });
  if (form === 'read') {
    const { value } = put;
    if (!validateReadMark(value)) return wrong();
    if (value.seq > store.head().seq) throw new XinuError('invalid_argument', 'the mark lies in the future');
    const before = old?.value as { seq?: number } | null | undefined;
    if (value.seq <= (before?.seq ?? 0)) return answer(old);
    return answer(t.putState({ key, value: { seq: value.seq }, deviceId }));
  }
  if (put.value !== null && !(form === 'roster' ? validateRoster : validateUnsentText)(put.value))
    return wrong();
  if (form === 'roster' && Buffer.byteLength(JSON.stringify(put.value)) > MAX_ROSTER) return wrong();
  // What belongs in the vault stays where it is typed until it is sent, and what was here of the text goes (SEC-322).
  const isLocal =
    form === 'unsent' && isForVault(put.value as unknown as UnsentText | null, threadId ?? '', o);
  const value = isLocal ? null : put.value;
  const local = isLocal ? { localOnly: true } : {};
  if (put.baseRev !== (old?.rev ?? 0)) {
    // The same value once more is a repeat, whatever the redactor took out of it.
    if (old !== undefined && canonicalJson(stateAsStored(t, value)) === canonicalJson(old.value))
      return { ...answer(old), ...local };
    throw new XinuError('conflict', 'another device was first', {
      rev: old?.rev ?? 0,
      value: old?.value ?? null,
    });
  }
  if (form === 'unsent' && value !== null) {
    const files = new Files({ store, r: t, deviceId, now: o.clock.now() });
    for (const a of (value as unknown as { attachments: { blob: string }[] }).attachments)
      if (!files.mayName(a.blob, threadId ?? '')) hidden('file');
  }
  if (isLocal && (old?.value ?? null) === null) return { ...answer(old), ...local };
  return { ...answer(t.putState({ key, value, deviceId })), ...local };
}

const isForVault = (
  unsent: UnsentText | null,
  thread: string,
  { t, clock, redactor }: { t: Tx; clock: Clock; redactor: Pick<Redactor, 'isKept'> },
): boolean =>
  unsent !== null &&
  staysOnDevice(
    unsent.text,
    unsent.attachments.map((a) => a.name),
    (words, at) => redactor.isKept(words, at, thread),
    earlier(t, thread, clock.now()),
  );
