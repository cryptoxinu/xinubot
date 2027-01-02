import type { CardRecord, ErrandAnswer, ErrandEdit, ErrandValue, Json } from '@xinu/proto';
import { validateErrandAnswer } from '@xinu/proto/validators';
import { XinuError } from '../errors.ts';
import type { CallContext } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import { drawCard } from './card.ts';
import { end, isLapsed, layOut, set, sourcesIn, wake } from './flow.ts';
import { withButton } from './pages.ts';
import type { ErrandParts } from './parts.ts';
import { fieldsOf } from './sheet.ts';
import { fileIn, insisted, ownLine, valueOf } from './sources.ts';
import { nameOfFile } from './files.ts';
import { change, readErrand } from './store.ts';
import { wordOf } from './tab.ts';
import type { Errand, KeptField, PlanLine } from './types.ts';
import { OVER } from './types.ts';
import { undecided } from './verify.ts';

const wrong = (why: string): never => {
  throw new XinuError('invalid_argument', why);
};
const late = (why: string): never => {
  throw new XinuError('conflict', why);
};

/** What the owner has put into one field with their own hand. */
function lineOf(key: string, t: Tx, e: Errand, f: KeptField, v: ErrandValue): PlanLine {
  const given = [v.text, v.options, v.on, v.file, v.blank].filter((x) => x !== undefined).length;
  if (given !== 1) return wrong('give one value for each field');
  if (v.blank !== undefined) return { field: f.id, source: { kind: 'blank', field: f.id } };
  if (v.on !== undefined) return ownLine(key, f.id, v.on ? 'true' : 'false');
  if (v.options !== undefined) {
    const [value, ...more] = v.options;
    if (value === undefined || more.length > 0) return wrong('choose one of them');
    return { field: f.id, source: { kind: 'option', field: f.id, value } };
  }
  if (v.file !== undefined) {
    const file = fileIn(t, e.space, v.file);
    if (file === null) return wrong('there is no such file in this space');
    const name = nameOfFile(t, e.threadId, v.file);
    return { field: f.id, source: { kind: 'file', name, sha256: v.file, bytes: file.bytes } };
  }
  return ownLine(key, f.id, v.text ?? '');
}

function edit(p: ErrandParts, t: Tx, e: Errand, a: ErrandEdit): void {
  if (isLapsed(p, e)) late('the time for this form is over: it has to be opened anew');
  if (e.state !== 'waiting_owner' || (e.step !== 'sheet' && e.step !== 'more'))
    late('there is no open sheet to change');
  if (a.rev !== e.rev) late('the sheet has changed since: look at it once more');
  if (!p.key.isThere) {
    // It is read at the start of the daemon. Where that went wrong, the next answer finds it.
    p.key.load().catch((error: unknown) => {
      p.log().error('errands.key', error);
    });
    late('the key of the forms is not read yet: try again in a moment');
  }
  const parts = sourcesIn(p, t, e);
  const fields = new Map(fieldsOf(e.plan).map((x) => [x.field.id, x.field]));
  const lines = new Map(e.plan.lines.map((l) => [l.field, l]));
  const insists = new Set(e.plan.insists);
  for (const v of a.values) {
    const f = fields.get(v.field) ?? wrong('there is no such field on this sheet');
    const line = lineOf(p.key.now(), t, e, f, v);
    const got = valueOf(parts, f, line);
    if ('why' in got) {
      if (got.isLimit !== true || line.source.kind !== 'file') return wrong(`${f.label}: ${got.why}`);
      // They have read it on the sheet and give the very same file again: it is their word against that of the page.
      const { sha256 } = line.source;
      const was = lines.get(f.id)?.source;
      if (was?.kind === 'file' && was.sha256 === sha256) insists.add(insisted(f.id, sha256, f.maxBytes ?? 0));
    }
    lines.set(f.id, line);
  }
  const { again, limit } = e.plan;
  const plan = {
    ...{ ...e.plan, lines: [...lines.values()] },
    ...(insists.size === 0 ? {} : { insists: [...insists] }),
    ...(a.submit === undefined ? {} : { submit: a.submit }),
    ...(a.again === undefined || again === undefined ? {} : { again: { ...again, ticked: a.again } }),
    // Both can only become less than what a sheet starts with (rule 13).
    ...(a.limit === undefined
      ? {}
      : {
          limit: {
            microUsd: Math.min(limit.microUsd, a.limit.microUsd),
            until: Math.min(limit.until, a.limit.until),
          },
        }),
  };
  layOut(p, t, { ...e, plan });
}

/** "This goes on" or "This sends" of a control that code could not place (rule 6). */
function classify(p: ErrandParts, t: Tx, e: Errand, a: Extract<ErrandAnswer, { kind: 'class' }>): void {
  const { unclear, ...plan } = e.plan;
  if (e.step !== 'class' || unclear?.ref !== a.ref) return late('nobody asks about this control any more');
  const { page, fields, button } = unclear;
  const word = wordOf(unclear.label);
  const is = a.is === 'sends' ? ('final' as const) : ('step' as const);
  const others = plan.classed.filter((c) => c.page !== page || c.word !== word);
  const classed = [...others, { word, page, fields, is }];
  // Where none was chosen yet, it is the one that is pressed there. It stands on no sheet, so the owner signs one with it.
  const isPressed = undecided(plan).some((x) => x.page === page);
  const next = withButton({ ...plan, classed }, page, { ...button, class: is }, { isPressed });
  const isSigned = !isPressed && e.signedRev !== undefined && e.signedRev === e.rev;
  wake(p, t, set(p, t, e, isSigned ? 'running' : 'planning', 'working', { plan: next }));
}

/** Approves for the next form what the owner has typed on this one. */
function keep(p: ErrandParts, t: Tx, e: Errand, names: readonly string[], deviceId: string): void {
  const fields = new Map(fieldsOf(e.plan).map((x) => [x.field.id, x.field]));
  const now = p.clock.now();
  // Without a day it would count as old, and be asked for again each time (rule 9).
  const as_of = new Date(now).toISOString().slice(0, 10);
  for (const name of names) {
    const [f, line] = [fields.get(name), e.record?.lines.find((l) => l.field === name)];
    if (f === undefined || line?.source.kind !== 'owner' || f.consent !== undefined || f.kind === 'check')
      return wrong('only what you typed yourself is kept');
    const { recordId } = p.answers().learn(t, {
      ...{ space: e.space, label: f.label, text: line.shown, errandId: e.id, labels: e.labels },
    });
    p.trackers().writeRecord(t, {
      ...{ space: e.space, collection: 'answers', key: {}, recordId, origin: 'owner', deviceId },
      ...{ labels: { ...NONE, spaces: [e.space] }, values: { status: 'approved', text: line.shown, as_of } },
      evidence: [{ kind: 'owner', ref: deviceId, digest: '', observedAt: now }],
    });
  }
}

/** Everything that the owner does on the card of an errand but its signature, which is one of a sheet (L42c). */
export function answered(
  p: ErrandParts,
  t: Tx,
  card: CardRecord,
  answer: Json,
  c: CallContext,
  isOpen: boolean,
): 'stays' {
  if (card.kind !== 'errand' || !validateErrandAnswer(answer))
    return wrong('the answer does not fit the card');
  const e = readErrand(t, card.body.errandId);
  const a: ErrandAnswer = answer;
  const now = p.clock.now();
  if (!isOpen && a.kind !== 'close')
    return late('this version fills in no forms: this one can only be closed');
  switch (a.kind) {
    case 'start': {
      if (e.state !== 'proposed') return late('it has begun already');
      const by = { device: c.deviceId, card: card.id, at: now };
      wake(p, t, set(p, t, e, 'planning', 'working', { by }));
      return 'stays';
    }
    case 'edit':
      edit(p, t, e, a);
      return 'stays';
    case 'class':
      classify(p, t, e, a);
      return 'stays';
    case 'keep_answer':
      keep(p, t, e, a.fields, c.deviceId);
      drawCard(p, t, change(t, e.id, now, {}));
      return 'stays';
    case 'close':
      if (e.state === 'pressed') return late('it is being sent at this moment');
      if (OVER.has(e.state) && e.state !== 'refused_by_site' && e.state !== 'handed_over')
        return late('it is over already');
      wake(p, t, end(p, t, e, { state: 'closed', step: 'closed' }), 'discarded');
      return 'stays';
  }
}
