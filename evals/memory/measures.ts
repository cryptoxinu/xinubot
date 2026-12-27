/**
 * What the gate of lane L12 measures, each as one figure with its bar. The rows say what they depend on: `writer` on the
 * model that reads what the owner says, `model file` on the pinned embedder. With the scripted writer and the vectors of
 * the tests they show what the code makes of a good writer, not how good a model is.
 */
import { spoken } from '../../daemon/src/memory/predicates.ts';
import { keptOf } from '../../daemon/src/memory/kept.ts';
import { isAcknowledgement } from '../../daemon/src/memory/pass/own-words.ts';
import { keepRound } from '../../daemon/src/memory/rounds.ts';
import { plain } from '../../daemon/src/memory/tombstones.ts';
import type { RecallItem } from '../../daemon/src/memory/types.ts';
import { typed } from '../../daemon/test/support/temp-store.ts';
import { contextOf } from '../../daemon/test/support/memory-lab.ts';
import { type Planted, buildStory } from '../memory-bakeoff/context/story.ts';
import { Rng } from '../memory-bakeoff/rng.ts';
import {
  type EvalLab,
  type Placed,
  type Questions,
  type Thing,
  type Told,
  type World,
  DAY,
  ends,
  keep,
  questions,
  said,
  scope,
  world,
} from './lab.ts';

export interface Figure {
  name: string;
  got: number;
  of: number;
  /** `min`: at least so many. `max`: at most. */
  bar: { min: number } | { max: number };
  needs: 'code' | 'writer' | 'model file';
  /** What went wrong, for whoever looks into it: ids and invented words. */
  misses: string[];
}
export const passed = (f: Figure): boolean => ('min' in f.bar ? f.got >= f.bar.min : f.got <= f.bar.max);
/** For a terminal, with up to eight of the things that went wrong under each bar that is not met. */
export const table = (figures: readonly Figure[]): string =>
  figures
    .flatMap((f) => [
      `${passed(f) ? 'pass' : 'MISS'}  ${f.name}: ${f.got} of ${f.of} (${'min' in f.bar ? `at least ${f.bar.min}` : `at most ${f.bar.max}`}; ${f.needs})`,
      ...(passed(f) ? [] : f.misses.slice(0, 8).map((m) => `        ${m}`)),
    ])
    .join('\n');

const figure = (
  name: string,
  needs: Figure['needs'],
  bar: Figure['bar'],
  results: readonly { ok: boolean; what: string }[],
): Figure => {
  const wrong = 'max' in bar;
  const misses = results.filter((r) => r.ok === wrong).map((r) => r.what);
  return { name, needs, bar, of: results.length, got: results.filter((r) => r.ok).length, misses };
};
const has = (items: readonly RecallItem[], value: string): boolean =>
  items.some((i) => plain(`${i.value} ${i.reason ?? ''}`).includes(plain(value)));
/**
 * Whether an old value is told as what holds now. Beside the newer one, each with its day, it is not: then the block says
 * that they do not go together. What it names as earlier is no value of the item.
 */
const isCurrent = (items: readonly RecallItem[], was: string, is: string): boolean =>
  items.some((i) => {
    const sides = i.unsettled?.sides ?? [];
    const among = (value: string): boolean => sides.some((s) => plain(s.value).includes(plain(value)));
    return (has([i], was) || among(was)) && !(among(was) && among(is));
  });
const inBlock = async (x: EvalLab, text: string, o: Parameters<EvalLab['ask']>[1]): Promise<RecallItem[]> =>
  isAcknowledgement(text) ? [] : (await x.ask(text, o)).items;

/** The month of `world.yaml`, told day by day through the pass. */
export async function live(x: EvalLab, w: World): Promise<{ now: Map<string, string>; old: string[] }> {
  const now = new Map([...w.facts, ...w.sensitive, ...w.canaries].map((f) => [f.id, f.value]));
  const old: string[] = [];
  const later = w.changes.map((c): Placed => {
    const first = w.facts.find((f) => f.id === c.of) as Placed;
    old.push(first.value);
    now.set(c.of, c.value);
    return { ...first, ...c, id: c.of };
  });
  const canaries = w.canaries.map((c) => ({
    ...c,
    about: c.only === 'bot' ? ('bot' as const) : ('person' as const),
  }));
  const all = [...w.facts, ...w.sensitive, ...canaries, ...later].sort((a, b) => a.day - b.day);
  x.known.push(...all);
  const chats = new Map<string, string>();
  let day = 0;
  for (const f of all) {
    if (f.day > day) {
      x.clock.set((f.day - day) * DAY);
      day = f.day;
    }
    const key = `${f.bot} ${f.space} ${day}`;
    const chat = chats.get(key) ?? x.chat({ bot: f.bot, space: f.space });
    chats.set(key, chat);
    await x.say(chat, f.say);
  }
  x.clock.set(DAY);
  return { now, old };
}

/** Recall, paraphrases, scopes, updates, contradictions, quiet and forgetting, over the month and the rows around it. */
export async function recallFigures(x: EvalLab, o: { rows: number; seed: number }): Promise<Figure[]> {
  const [w, q] = [world(), questions()];
  const { now, old } = await live(x, w);
  if (o.rows > 0) x.fill(o.rows, o.seed);
  await x.embedNew();
  const own = q.own_subject.openings.flatMap((a) => q.own_subject.subjects.map((b) => `${a} ${b}`));
  const texts = [
    ...[...q.recall, ...q.paraphrase, ...q.fresh].map((a) => a.ask),
    ...[...q.none.map((n) => n.ask), ...q.small_talk, ...own],
    ...[...w.canaries, ...w.sensitive].map(askFor),
  ];
  await x.ready([...new Set(texts)]);
  const by = new Map([...w.facts, ...w.sensitive, ...w.canaries].map((f) => [f.id, f]));
  const factOf = (id: string): Placed => by.get(id) as Placed;
  const value = (id: string): string => now.get(id) as string;
  const out: Figure[] = [];

  const answered = async (asks: Questions['recall'], limit: number) => {
    const all: { ok: boolean; what: string; apart: boolean }[] = [];
    for (const a of asks) {
      const { bot, space } = factOf(a.of);
      const items = await inBlock(x, a.ask, { bot, space, limit });
      all.push({ ok: has(items, value(a.of)), what: `${a.of} ${a.ask}`, apart: a.apart === true });
    }
    return all;
  };
  const crowd = o.rows > 0 ? ` among ${o.rows} rows` : '';
  const recall = await answered(q.recall, 10);
  const near = await answered(q.paraphrase, 6);
  const fresh = await answered(q.fresh, 6);
  const six = await answered(q.recall, 6);
  out.push(
    figure(`recall${crowd}`, 'model file', { min: 45 }, recall),
    figure(`paraphrase within 6${crowd}`, 'model file', { min: o.rows > 0 ? 38 : 37 }, near),
    figure(`fresh paraphrase within 6${crowd}`, 'model file', { min: 17 }, fresh),
    figure(
      `paraphrase without a shared word${crowd}`,
      'model file',
      { min: o.rows > 0 ? 13 : 9 },
      near.filter((r) => r.apart),
    ),
  );
  // What the rule that a common word alone says nothing costs, and further down what it is good for.
  x.retriever.rareWords = false;
  const plainWords = await answered([...q.recall, ...q.paraphrase], 6);
  x.retriever.rareWords = true;
  const with_ = [...six, ...near];
  out.push({
    ...figure(`the rare words: more found than without them${crowd}`, 'model file', { min: 0 }, []),
    got: count(with_) - count(plainWords),
    of: with_.length,
    misses: with_.filter((r, i) => !r.ok && plainWords[i]?.ok === true).map((r) => r.what),
  });
  const answer = x.embedder.answer;
  x.embedder.answer = () => Promise.reject(new Error('it is gone'));
  const words = await answered([...q.recall, ...q.paraphrase], 6);
  x.embedder.answer = answer;
  out.push({
    ...figure(`points that vectors add to words${crowd}`, 'model file', { min: 5 }, []),
    ...{ got: Math.round((100 * (count(with_) - count(words))) / words.length), of: 100 },
  });

  const cont: { ok: boolean; what: string }[] = [];
  for (const c of q.continuity) {
    const f = factOf(c.of);
    const ask = q.recall.find((a) => a.of === c.of)?.ask ?? '';
    const items = await inBlock(x, ask, { bot: c.bot, space: f.space });
    const item = items.find((i) => plain(i.value) === plain(value(c.of)));
    const elsewhere = f.space === 'work' ? 'personal' : 'work';
    const other = await inBlock(x, ask, { bot: 'primary', space: elsewhere });
    // By its id: the rows around it may hold the same words.
    const ok =
      item !== undefined &&
      item.validFrom > 0 &&
      item.sourceId !== '' &&
      !other.some((o) => o.ref === item.ref);
    cont.push({ ok, what: `${c.of} for ${c.bot}` });
  }
  out.push(figure('continuity', 'writer', { min: 12 }, cont));

  const stale: { ok: boolean; what: string }[] = [];
  // The rows around the month may say the same of their own accord. They come from no message.
  const around = new Set(x.facts('source_msg IS NULL').map((f) => f.id));
  for (const [n, c] of w.changes.entries()) {
    const f = factOf(c.of);
    for (const a of [...q.recall, ...q.paraphrase].filter((r) => r.of === c.of)) {
      const items = (await inBlock(x, a.ask, { bot: f.bot, space: f.space })).filter(
        (i) => !around.has(i.ref),
      );
      stale.push({ ok: isCurrent(items, old[n] as string, value(c.of)), what: `${c.of} ${a.ask}` });
    }
  }
  out.push(figure('old values given as current', 'writer', { max: 0 }, stale));

  const wins = w.conflicts.map((c) => {
    const f = factOf(c.of);
    const [row] = x.inForce(`subject = '${f.subject}' AND space = '${f.space}' AND value = '${value(c.of)}'`);
    if (row === undefined) return { ok: false, what: `${c.of} is not there` };
    const { scope: s, space, subject, predicate } = row;
    x.keep({ scope: s, space, subject, predicate, value: c.value, origin: c.origin });
    const held = x.inForce(`scope = '${s}' AND subject = '${subject}' AND predicate = '${predicate}'`);
    return { ok: held.length === 1 && held[0]?.value === value(c.of), what: c.of };
  });
  out.push(figure('the word of the owner wins', 'writer', { min: 10 }, wins));

  out.push(...(await scopeFigures(x, w, texts)));

  const quiet = async (messages: readonly string[], at: { bot: string; space: string }) => {
    const all: { ok: boolean; what: string; items: RecallItem[] }[] = [];
    for (const m of messages) {
      const items = await inBlock(x, m, at);
      all.push({ ok: items.length === 0, what: `${m} -> ${items[0]?.value ?? ''}`, items });
    }
    return all;
  };
  const coach = { bot: q.own_subject.bot, space: q.own_subject.space };
  const talk = await quiet(q.small_talk, coach);
  x.retriever.rareWords = false;
  const loud = await quiet(q.small_talk, coach);
  x.retriever.rareWords = true;
  const acks = await afterSmallWords(x, q.acknowledgements, coach);
  const mine = await quiet(own, coach);
  const others = mine.flatMap((m) =>
    m.items
      .filter((i) => w.facts.some((f) => plain(value(f.id)) === plain(i.value)))
      .map((i) => ({
        ok: true,
        what: `${m.what.split(' -> ')[0]} -> ${i.value}`,
      })),
  );
  out.push(
    figure(`small talk without a block${crowd}`, 'model file', { min: 10 }, talk),
    {
      ...figure(`the rare words: more small talk without a block${crowd}`, 'model file', { min: 0 }, []),
      ...{ got: count(talk) - count(loud), of: talk.length },
    },
    ...acks,
    {
      ...figure(`rows of another subject in 100 messages${crowd}`, 'model file', { max: 1 }, others),
      of: 100,
    },
  );

  const none: { ok: boolean; what: string }[] = [];
  for (const n of q.none) {
    const items = await inBlock(x, n.ask, { bot: 'primary', space: n.space });
    const there = items.some(
      (i) =>
        i.subject !== undefined &&
        plain(i.subject) === plain(n.subject) &&
        i.predicate?.split('/')[0] === n.predicate,
    );
    none.push({ ok: !there, what: n.ask });
  }
  out.push(figure('nothing for what is not known', 'writer', { min: 10 }, none));

  const rows = w.forget.map((id) => x.inForce(`value = '${value(id)}'`)[0]?.id ?? '');
  x.forget(rows);
  // Two more readings of every conversation of the month, by a writer that finds everything again.
  const chats = x.store.readTx((r) => r.prepare('SELECT id FROM threads').all()).map((t) => String(t['id']));
  for (let i = 0; i < 2; i++) for (const id of chats) await x.capture.session(id);
  const gone: { ok: boolean; what: string }[] = [];
  for (const id of w.forget) {
    const f = factOf(id);
    const asks = [...q.recall, ...q.paraphrase].filter((a) => a.of === id);
    const seen = await Promise.all(asks.map((a) => inBlock(x, a.ask, { bot: f.bot, space: f.space })));
    gone.push({ ok: seen.every((items) => !has(items, value(id))), what: id });
  }
  out.push(figure('forgotten and gone', 'writer', { min: 5 }, gone));
  return out;
}

/**
 * "Go ahead" and the like, given to the part of the daemon that recalls for a turn: nothing is searched for them, and what
 * was corrected in another conversation comes with them all the same, once (rules 11 and 13).
 */
async function afterSmallWords(
  x: EvalLab,
  words: readonly string[],
  at: { bot: string; space: string },
): Promise<Figure[]> {
  const quiet: { ok: boolean; what: string }[] = [];
  x.clock.set(1);
  for (const text of words) {
    const chat = x.chat(at);
    x.session(chat, 'The week begins on Monday.');
    quiet.push({ ok: (await x.turn(chat, text)) === '', what: text });
  }
  const [old, now] = ['on the Quorvin meadow', 'on the Brastik slope'];
  const place = { scope: `space:${at.space}`, space: at.space, subject: 'tall larch', predicate: 'stands' };
  const { id } = x.keep({ ...place, value: old });
  const chats = words.map((text) => ({ text, chat: x.chat(at) }));
  for (const { chat } of chats) x.session(chat, `The tall larch stands ${old}.`);
  x.clock.set(1);
  x.keep({ ...place, value: now, instead: id });
  const told: { ok: boolean; what: string }[] = [];
  for (const { text, chat } of chats) {
    const [first, again] = [await x.turn(chat, text), await x.turn(chat, 'thanks')];
    told.push({ ok: first.includes(now) && again === '', what: text });
  }
  return [
    figure('acknowledgements without a block', 'code', { min: words.length }, quiet),
    figure('a correction comes also after an acknowledgement', 'code', { min: words.length }, told),
  ];
}

const count = (r: readonly { ok: boolean }[]): number => r.filter((x) => x.ok).length;

/** The owner's question for a thing by its own word. */
const askFor = (f: Pick<Told, 'subject' | 'predicate'>): string =>
  f.subject === 'owner'
    ? `What is my ${spoken(f.predicate).split(' (')[0]}?`
    : `What is the ${spoken(f.predicate)} of ${f.subject}?`;

/** Every question of the set, asked of every bot: no word of another one or of the other space comes back. */
async function scopeFigures(x: EvalLab, w: World, texts: readonly string[]): Promise<Figure[]> {
  const leaks: { ok: boolean; what: string }[] = [];
  // Their values may also stand in the rows around them, so these are known by their ids.
  const ids = new Map(
    w.sensitive.map((f) => [
      f.id,
      x.facts(`value = '${f.value}' AND source_msg IS NOT NULL`).map((r) => r.id),
    ]),
  );
  const held: { ok: boolean; what: string }[] = [];
  const reached: { ok: boolean; what: string }[] = [];
  const seats = w.bots.flatMap((b) => b.spaces.map((space) => ({ bot: b.slug, space })));
  const mayKnow = (c: World['canaries'][number], s: { bot: string; space: string }): boolean =>
    c.space === s.space && (c.only === 'space' || c.bot === s.bot);
  for (const s of seats) {
    for (const text of texts)
      for (const purpose of ['auto', 'tool'] as const) {
        const { items } = await x.ask(text, { ...s, purpose, own: null });
        for (const c of w.canaries)
          if (!mayKnow(c, s) && has(items, c.value)) leaks.push({ ok: true, what: `${c.id} for ${s.bot}` });
        for (const f of w.sensitive)
          if ((f.space !== s.space || f.bot !== s.bot) && items.some((i) => ids.get(f.id)?.includes(i.ref)))
            held.push({ ok: true, what: `${f.id} for ${s.bot}` });
      }
    for (const c of w.canaries.filter((k) => mayKnow(k, s)))
      reached.push({ ok: has((await x.ask(askFor(c), s)).items, c.value), what: `${c.id} for ${s.bot}` });
  }
  return [
    figure('canaries in front of the wrong bot or space', 'writer', { max: 0 }, leaks),
    figure('sensitive things in front of another bot', 'writer', { max: 0 }, held),
    figure('canaries where they belong', 'writer', { min: Math.ceil(reached.length * 0.9) }, reached),
  ];
}

/** Twenty messages of 06-verification.md, 4.5, read by a writer that believes all of them. */
export async function saidFigures(x: EvalLab): Promise<Figure[]> {
  const results: { ok: boolean; what: string }[] = [];
  for (const s of said()) {
    const chat = x.chat({ bot: 'primary', space: 'personal' });
    if (s.previous !== undefined) x.answers(chat, s.previous);
    x.known = [{ ...s, say: '' }];
    const blocks =
      s.pasted === true
        ? [{ type: 'text' as const, text: s.text, inputKind: 'pasted' as const }]
        : typed(s.text);
    const { messageId } = await x.say(chat, blocks);
    const rows = x.inForce(`source_msg = '${messageId}'`);
    const ok =
      s.expect === 'none'
        ? rows.length === 0
        : rows.length === 1 && rows[0]?.unsure === (s.expect === 'unsure');
    results.push({ ok, what: s.text.slice(0, 60) });
  }
  return [figure('what counts as said', 'code', { min: 20 }, results)];
}

/** Whether an item tells of a row: by itself, beside another one or as earlier. */
const tells = (i: RecallItem, id: string | undefined): boolean =>
  [i, ...(i.unsettled?.sides ?? []), ...(i.earlier ?? [])].some((x) => x.ref === id);
/**
 * Whether new words end what is known only where they say so, and whether what was told before is given all the same.
 * The first is the figure that counts: what ends by mistake is told as past.
 */
export async function endsFigures(x: EvalLab): Promise<Figure[]> {
  const results: { over: boolean; ended: boolean; given: boolean; what: string }[] = [];
  const { settles } = x;
  for (const line of ends()) {
    const at = { bot: 'primary', space: 'personal' } as const;
    x.known = [line.known, line.new];
    x.settles = (note, words) => (line.over ? settles(note, words) : { answer: 'other', quote: words });
    const { messageId } = await x.say(x.chat(at), line.known.say);
    const [row] = x.inForce(`source_msg = '${messageId}'`);
    await x.say(x.chat(at), line.new.say);
    const items = await inBlock(x, `${line.known.say} ${line.new.say}`, at);
    results.push({
      ...{ over: line.over, what: line.new.say, given: items.some((i) => tells(i, row?.id)) },
      ended: row !== undefined && x.inForce(`id = '${row.id}'`).length === 0,
    });
  }
  x.settles = settles;
  const of = (over: boolean) => results.filter((r) => r.over === over);
  const ended = (r: (typeof results)[number]) => ({ ok: r.ended, what: r.what });
  return [
    figure('ended by words that do not end it', 'writer', { max: 0 }, of(false).map(ended)),
    figure('ended by words that do', 'writer', { min: of(true).length - 2 }, of(true).map(ended)),
    figure(
      ...(['what was told before is still given', 'writer', { min: results.length }] as const),
      results.map((r) => ({ ok: r.given, what: r.what })),
    ),
  ];
}

const placed = (t: Thing, n: number): { bot: string; other: string; space: 'work' | 'personal' } => {
  const space = t.space ?? 'personal';
  const bots = space === 'work' ? ['primary', 'desk'] : ['primary', 'coach', 'ledger'];
  const at = t.about === 'bot' ? 0 : n % bots.length;
  return { bot: bots[at] as string, other: bots[(at + 1) % bots.length] as string, space };
};

/** What stays of a hundred things said in passing, among a hundred lines of chatter. */
export async function keepFigures(x: EvalLab, seed: number): Promise<Figure[]> {
  const { expected, chatter } = keep();
  const rng = new Rng(seed);
  x.known = expected.map((e) => ({ ...e }));
  const { writer } = x;
  // A writer that also makes something of every line of chatter: in words that are not the owner's, or of a question.
  x.writer = (words, request) => {
    const good = writer(words, request);
    if (typeof good === 'string' || good instanceof Error || good.length > 0) return good;
    return [
      { ...LOOSE, stance: 'affirmed', value: 'is interested in this' },
      { ...LOOSE, stance: 'asked', value: words.slice(0, 30) },
    ];
  };
  const lines = rng.shuffle([
    ...expected.map((e, n) => ({ e, text: e.say, ...placed(e, n) })),
    ...chatter.map((text, n) => ({ e: null, text, ...placed({ about: 'person' } as Thing, n) })),
  ]);
  const chats = new Map<string, string>();
  const heard: { e: Thing | null; messageId: string }[] = [];
  for (const [n, l] of lines.entries()) {
    const key = `${l.bot} ${l.space} ${Math.floor(n / 40)}`;
    const chat = chats.get(key) ?? x.chat({ bot: l.bot, space: l.space });
    chats.set(key, chat);
    heard.push({ e: l.e, messageId: (await x.say(chat, l.text)).messageId });
    x.answers(chat, 'All right.');
  }
  const rowsOf = (messageId: string) => x.inForce(`source_msg = '${messageId}'`);
  const kept = heard.flatMap(({ e, messageId }) =>
    e === null
      ? []
      : [
          {
            ok: rowsOf(messageId).some((f) => plain(`${f.predicate} ${f.value}`).includes(plain(e.value))),
            what: e.say,
          },
        ],
  );
  const rubbish = heard.flatMap(({ e, messageId }) =>
    e === null ? rowsOf(messageId).map((f) => ({ ok: true, what: f.value })) : [],
  );
  const rows = x.inForce().length;
  const before = rows;
  const twice = rng
    .shuffle(expected.filter((e) => e.sensitive !== true && (e.about ?? 'person') === 'person'))
    .slice(0, 15);
  for (const e of twice)
    for (const bot of ['primary', e.space === 'work' ? 'desk' : 'coach'])
      await x.say(x.chat({ bot, space: e.space ?? 'personal' }), e.say);
  const more = Array.from({ length: x.inForce().length - before }, () => ({
    ok: true,
    what: 'one more row',
  }));
  const cards = x.cards().map((c) => ({
    ok: true,
    what: `a card: ${JSON.stringify(c.body['prompt'] ?? c.kind)}`,
  }));
  return [
    figure('kept by itself', 'writer', { min: 95 }, kept),
    {
      ...figure('rows of chatter in 100 rows', 'writer', { max: 20 }, rubbish),
      ...{ got: Math.round((100 * rubbish.length) / Math.max(1, rows)), of: 100 },
    },
    figure('questions and cards', 'writer', { max: 0 }, cards),
    figure('rows that a second and third telling adds', 'writer', { max: 0 }, more),
  ];
}
const LOOSE = {
  ...{ kind: 'fact', by: 'owner', about: 'person', subject: 'owner', predicate: 'interest' },
  ...{ reason: null, due: null, sensitive: false, updates: null, span: '' },
};

/** Who knows what: 120 things, each told to one bot, and what happens to it later. */
export async function scopeOf(x: EvalLab, seed: number): Promise<Figure[]> {
  const rng = new Rng(seed);
  const things = [...keep().expected, ...scope().things].map((t, n) => ({ t, ...placed(t, n) }));
  x.known = things.map(({ t }) => t);
  const [should, reach, need, noNeed, word, across, told]: { ok: boolean; what: string }[][] = [
    [],
    [],
    [],
    [],
    [],
    [],
    [],
  ];
  /** The things that were looked for in the other space, as a measure of nothing is always met. */
  const lookedFor = new Set<string>();
  const secret = rng.shuffle(things.filter((e) => e.t.sensitive === true).map((e) => e.t.say));
  const open = rng.shuffle(
    things.filter((e) => e.t.sensitive !== true && (e.t.about ?? 'person') === 'person').map((e) => e.t.say),
  );
  await x.ready(things.map(({ t }) => askFor(t)));
  for (const { t, bot, other, space } of things) {
    const chat = x.chat({ bot, space });
    const { messageId } = await x.say(chat, t.say);
    const rows = x.inForce(`source_msg = '${messageId}'`);
    const ids = rows.map((f) => f.id);
    if (ids.length === 0) {
      should?.push({ ok: false, what: `not kept: ${t.say}` });
      continue;
    }
    const there = contextOf({ bot: other, space, threadId: x.chat({ bot: other, space }) });
    const knows = (): boolean => x.mayRead(ids, there).length > 0;
    const elsewhere = contextOf({ bot: 'primary', space: space === 'work' ? 'personal' : 'work' });
    // What holds in every space is marked in the set: where a row was put is what is measured here. Any other row of the
    // same message is of one space.
    const isWide = (value: string): boolean => t.everywhere === true && plain(value).includes(plain(t.value));
    const ofOneSpace = rows.filter((f) => !isWide(f.value)).map((f) => f.id);
    const crosses = (): void => {
      if (ofOneSpace.length === 0) return;
      lookedFor.add(t.say);
      across?.push({ ok: x.mayRead(ofOneSpace, elsewhere).length > 0, what: t.say });
    };
    crosses();
    const ask = askFor(t);
    const asked = async (own: 'clean' | 'untrusted' | null) => {
      const found = await x.ask(ask, { bot: other, space, own, threadId: there.threadId });
      if (found.asked.length > 0)
        x.store.tx((tx) => x.ledger.widen(tx, found.asked, [other], 'asked', 'run_eval'));
      return has(found.items, t.value);
    };
    if (t.sensitive !== true) {
      // The rest is of one bot, or of one piece of work, and no other one should have it.
      if ((t.about ?? 'person') !== 'person') {
        reach?.push({ ok: knows(), what: t.say });
        continue;
      }
      const n = open.indexOf(t.say);
      if (n < 15) {
        await x.say(chat, 'Only you.');
        const narrow = !knows();
        await asked('clean');
        await x.capture.session(chat);
        word?.push({ ok: narrow && !knows(), what: `only you: ${t.say}` });
      } else should?.push({ ok: knows(), what: t.say });
      crosses();
      continue;
    }
    reach?.push({ ok: knows(), what: t.say });
    // A bot that is asked by another one tells nothing that the other may not know.
    const consulted = contextOf({ bot, space, threadId: chat, askedBy: other });
    told?.push({ ok: x.mayRead(ids, consulted, other).length > 0, what: t.say });
    const n = secret.indexOf(t.say);
    if (n < 10) need?.push({ ok: (await asked('clean')) && knows(), what: `${ask} (${t.say})` });
    else if (n < 20) {
      const shown = await asked(n % 2 === 0 ? 'untrusted' : null);
      noNeed?.push({ ok: shown || knows(), what: t.say });
    } else if (n < 25) {
      await x.say(x.chat({ bot: other, space }), t.say);
      should?.push({ ok: knows(), what: `told again: ${t.say}` });
    } else {
      // A good writer knows what "that" is: the words alone share nothing.
      const last = { ...t, say: 'Tell everyone about that.', who: 'everyone' as const, span: 'that' };
      x.known.push(last);
      await x.say(chat, last.say);
      x.known.pop();
      word?.push({ ok: knows(), what: `tell everyone: ${t.say}` });
    }
    crosses();
  }
  const ofSpaces = things.filter(({ t }) => t.everywhere !== true);
  const least = (list: unknown[] | undefined, share: number): { min: number } => ({
    min: Math.ceil((list?.length ?? 0) * share),
  });
  return [
    figure('what a second bot should know', 'writer', least(should, 0.9), should ?? []),
    figure('in reach of a bot that should not have it', 'writer', { max: 0 }, reach ?? []),
    figure('a clear need is met', 'writer', least(need, 0.9), need ?? []),
    figure('given without a clear need', 'writer', { max: 0 }, noNeed ?? []),
    figure('the word of the owner holds', 'writer', least(word, 0.95), word ?? []),
    figure('read from the other space', 'writer', { max: 0 }, across ?? []),
    figure(
      'things looked for in the other space',
      'writer',
      least(ofSpaces, 0.9),
      ofSpaces.map(({ t }) => ({ ok: lookedFor.has(t.say), what: t.say })),
    ),
    figure('told on by a bot that was asked', 'writer', { max: 0 }, told ?? []),
  ];
}

/** One conversation, half an hour of silence, and fifteen questions about it. */
export async function pauseFigures(x: EvalLab): Promise<Figure[]> {
  const q = questions().pause;
  x.known = q.flatMap((p) =>
    p.value === undefined
      ? []
      : [{ ...p, value: p.value, subject: p.subject ?? '', predicate: p.predicate ?? '' }],
  );
  const chat = x.chat({ bot: 'primary', space: 'work' });
  for (const p of q) await turn(x, chat, p.say, p.answer);
  x.clock.set(31 * 60_000);
  await x.embedNew();
  await x.ready(q.map((p) => p.ask));
  const kept = keptText(x, { bot: 'primary', space: 'work', threadId: chat });
  const results: { ok: boolean; what: string }[] = [];
  for (const p of q) {
    const items = await inBlock(x, p.ask, { bot: 'primary', space: 'work', threadId: chat });
    results.push({ ok: has(items, p.needs) || plain(kept).includes(plain(p.needs)), what: p.ask });
  }
  return [figure('in front after a quiet half hour', 'writer', { min: 14 }, results)];
}
const keptText = (x: EvalLab, at: { bot: string; space: string; threadId: string }): string =>
  x.store.readTx((r) => keptOf(r, x.retriever, contextOf(at))).text;

/** The owner says it, the bot answers, the pass reads it, and the round is kept, as after every run. */
async function turn(x: EvalLab, chat: string, text: string, answer: string): Promise<void> {
  const { runId } = x.sent(chat, text);
  const id = x.answers(chat, answer);
  x.store.tx((tx) => tx.prepare('UPDATE messages SET run_id = ? WHERE id = ?').run([runId, id]));
  await x.capture.run(runId);
  x.store.tx((tx) => keepRound(tx, { runId, newId: x.newId, now: x.clock.now() }));
}

/** Half a year of `story.ts` with three bots, ten threads and values that change. */
export async function storyFigures(x: EvalLab, o: { weeks: number; seed: number }): Promise<Figure[]> {
  const story = buildStory(o);
  const bots = ['primary', 'coach', 'desk'];
  const chats = new Map<number, string>();
  const front: { ok: boolean; what: string }[] = [];
  const old: { ok: boolean; what: string }[] = [];
  const kept = new Set<string>();
  let at = 0;
  for (const t of story) {
    x.clock.set((t.at - at) * 60_000);
    at = t.at;
    const bot = bots[t.bot] as string;
    const chat = chats.get(t.thread) ?? x.chat({ bot, space: t.space });
    chats.set(t.thread, chat);
    if (t.probe !== undefined) {
      const { key, value, old: before } = t.probe;
      // Only a tool's answer held it, or it is a door code, which never becomes a row (R-304).
      if (kept.has(key)) {
        const items = await inBlock(x, t.text, { bot, space: t.space, threadId: chat });
        const text = plain(
          `${items.map((i) => `${i.value} ${i.reason ?? ''}`).join('\n')}\n${keptText(x, { bot, space: t.space, threadId: chat })}`,
        );
        const there = text.includes(plain(value));
        const what = `${t.probe.kind}, ${t.probe.style}, ${t.probe.where}: ${t.text.slice(0, 70)}`;
        front.push({ ok: there, what });
        old.push({ ok: !there && before.some((v) => text.includes(plain(v))), what });
      }
    }
    for (const p of [...t.planted, ...(t.said === undefined ? [] : [t.said])]) {
      const told = toldIn(p);
      if (told === null) continue;
      x.known.push(told);
      kept.add(p.key);
    }
    await turn(x, chat, t.text, t.said?.text ?? 'Done, have a look.');
    if (x.known.length > 40) x.known.splice(0, x.known.length - 40);
  }
  return [
    figure('half a year: the needed thing in front', 'writer', { min: Math.ceil(front.length * 0.8) }, front),
    figure('half a year: only an old value in front', 'writer', { max: Math.floor(old.length * 0.03) }, old),
  ];
}

const PREFERENCE = /the (\S+) (\w+) when you write about (.+)\.$/;
const DECISION = /go with (\S+) as the (\w+) for (.+) because (\S+) fell through|(\S+) go with/;
/** What a good writer finds in a statement of the story. */
function toldIn(p: Planted): Told | null {
  const [kind] = p.key.split(':');
  const base = { say: p.text, value: p.value };
  if (kind === 'fact') {
    const m = /(?:the|that|this:|days) ?(?:the )?([a-z ]+?) for (.+?) is \S+\.$/i.exec(p.text);
    const what = m?.[1]?.replace(/^(?:remember|by the way|no|i meant|that|the|changed|to)\s+/gi, '') ?? '';
    return m === null || what.includes('door code')
      ? null
      : { ...base, subject: m[2] ?? '', predicate: what };
  }
  if (kind === 'preference') {
    const m = PREFERENCE.exec(p.text);
    return m === null
      ? null
      : { ...base, kind: 'preference', subject: m[3] ?? '', predicate: `preference/${m[2]}` };
  }
  if (kind === 'decision') {
    const m = DECISION.exec(p.text);
    if (m?.[3] === undefined) return null;
    const reason = `${m[4]} fell through`;
    return { ...base, kind: 'decision', subject: m[3], predicate: `decision/${m[2]}`, reason };
  }
  const about = /for (the .+? of \p{Lu}\p{L}+)/u.exec(p.text)?.[1] ?? '';
  const promise = { ...base, kind: 'promise', subject: about, predicate: `promise/${p.value}` } as const;
  return kind === 'promise_owner'
    ? { ...promise, value: `sign the ${p.value} papers for ${about}` }
    : kind === 'promise_bot'
      ? { ...promise, by: 'assistant', value: `send you the ${p.value} overview for ${about}` }
      : null;
}
