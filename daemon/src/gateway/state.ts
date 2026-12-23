import type { Json, JsonObject, OwnerStateEntry, StatePut, StatePutAnswer } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import { validateReadMark, validateRoster, validateUnsentText } from '@xinu/proto/validators';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { OwnerStateRow, Store, Tx } from '../store/index.ts';
import { Visibility, hidden } from './private.ts';

const MAX_ROSTER = 64 * 1024;

export const stateEntry = (r: OwnerStateRow): OwnerStateEntry => ({ ...r });

const wrong = (): never => {
  throw new XinuError('invalid_argument', 'the value does not fit the key');
};

/** `PUT /state/{key}` (rule 32), in one transaction with the row it was decided on. */
export function putOwnerState(
  o: { store: Store; clock: Clock; t: Tx; deviceId: string },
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
  const { value } = put;
  const old = store.ownerState({ key })[0];
  const stateSeq = store.ownerState({ after: 0 }).at(-1)?.stateSeq ?? 0;
  const asStored = (r: OwnerStateRow | undefined): StatePutAnswer => ({
    ...{ rev: r?.rev ?? 0, stateSeq: r?.stateSeq ?? stateSeq, value: r?.value ?? null },
  });
  if (form === 'read') {
    if (!validateReadMark(value)) return wrong();
    if (value.seq > store.head().seq) throw new XinuError('invalid_argument', 'the mark lies in the future');
    const before = old?.value as { seq?: number } | null | undefined;
    if (value.seq <= (before?.seq ?? 0)) return asStored(old);
    return asStored(t.putState({ key, value: { seq: value.seq }, deviceId }));
  }
  if (value !== null && !(form === 'roster' ? validateRoster : validateUnsentText)(value)) return wrong();
  if (form === 'roster' && Buffer.byteLength(JSON.stringify(value)) > MAX_ROSTER) return wrong();
  if (put.baseRev !== (old?.rev ?? 0)) {
    if (old !== undefined && same(t, value, old.value)) return asStored(old);
    throw new XinuError('conflict', 'another device was first', {
      rev: old?.rev ?? 0,
      value: old?.value ?? null,
    });
  }
  if (form === 'unsent' && value !== null) {
    for (const a of (value as unknown as { attachments: { blob: string }[] }).attachments) {
      const there = t.prepare('SELECT 1 FROM blobs WHERE sha256 = ?').get([a.blob]);
      if (there === undefined || !seen.blob(a.blob)) hidden('file');
    }
  }
  return asStored(t.putState({ key, value, deviceId }));
}

/** Whether a value that is sent again is what is stored, after what the redactor may have taken out of it. */
function same(t: Tx, sent: Json, stored: Json | null): boolean {
  const plain = (v: Json | null): Json => {
    const o = v as JsonObject | null;
    if (o === null || typeof o['text'] !== 'string') return v;
    const text = t.clean(o['text']);
    // The ranges of a text that was redacted have moved with it.
    return text === o['text'] && !text.includes('[') ? o : { ...o, text, ranges: [] };
  };
  return canonicalJson(plain(sent)) === canonicalJson(plain(stored));
}
