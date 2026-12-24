/**
 * Plays a story through the context rules and looks, at every question, at what stands in front of the model. No model
 * takes part: what a model would write into a log or a digest is replaced by a writer that keeps each line with a given
 * chance, or by the code-written fallback. So the result says what the design can do, not what a model does with it.
 */
import { Rng } from '../rng.ts';
import type { ModelFacts } from './models.ts';
import { FIXED, PREFIX, START, type Limits } from './rule.ts';
import type { Planted, Probe, Turn } from './story.ts';

export interface Line {
  key: string;
  text: string;
  tokens: number;
  at: number;
  /** 3: decisions and promises, 2: facts, preferences, identifiers, 1: everything else. */
  weight: 1 | 2 | 3;
}
export interface Memory {
  text: string;
  at: number;
  /** Who may read it: a bot in a space, or the whole space. */
  space: string;
  bot: number | undefined;
  key: string;
}
export interface Design {
  name: string;
  limits: (m: ModelFacts) => Limits;
  /** Chance that a model writes a line down, each time it writes. 'code': the fallback without a model. */
  writer: number | 'code';
  /** Finds stored items for a question among those before `at`; best first. */
  recall?: (question: string, at: number, bot: number, space: string) => Memory[];
  /** Items in the recall block; six in L12. */
  items?: number;
  /** Current decisions, promises, preferences and changed values of the thread, from rows, in the volatile block. */
  register: boolean;
  /** Called at every question with what the model would read. */
  onProbe?: (read: { context: string; recalled: string; rows: string }, turn: number, o: Outcome) => void;
  /** What the always-loaded file of 550 tokens holds, for all threads of the space: the newest lines of these kinds. */
  core?: RegExp;
  /** Chance that a statement without a trigger phrase becomes a row of the register at once. */
  caught: number;
}
export interface Outcome {
  probe: Probe;
  /** The value that holds is in front of the model. */
  front: boolean;
  /** For a decision: its reason too. */
  reason: boolean;
  /** Only a value that no longer holds is in front of it. */
  old: boolean;
  by: 'context' | 'recall' | 'register' | 'none';
}
export interface Played {
  outcomes: Outcome[];
  dollars: number;
  compactions: number;
  sessions: number;
  requests: number;
  /** Requests above what the model's window holds. */
  tooLong: number;
  largest: number;
}
const DIGEST = 1_500;
const VOLATILE = 700;
const REGISTER = 400;
const CORE = 550;
const LINE = 30;
const tokensOf = (s: string): number => Math.ceil(Buffer.byteLength(s) / 3.5);
const weightOf = (p: Planted): Line['weight'] =>
  ['decision', 'promise_bot', 'promise_owner'].includes(p.key.split(':')[0] ?? '') ? 3 : 2;
const lineOf = (p: Planted, at: number): Line => ({
  key: p.key,
  text: p.text,
  tokens: tokensOf(p.text) + 6,
  at,
  weight: weightOf(p),
});

interface Entry {
  tokens: number;
  text: string;
  owner: boolean;
  turn: number;
  lines: Line[];
}
interface Session {
  notes: Line[];
  notesTokens: number;
  entries: Entry[];
  last: number;
  model: string;
}

/**
 * Whom a statement reaches when no trigger phrase marks it. 'own': the bot's journal, as in L12 rule 20. 'decisions':
 * decisions, promises and preferences are rows of the space. 'words': all that the owner said in their own words is.
 */
export type Share = 'own' | 'decisions' | 'words';
/** Everything that the stores of L12 could hold by the end, with its time. `writer` as in `Design`. */
export function memories(story: readonly Turn[], writer: Design['writer'], share: Share, seed = 5): Memory[] {
  const rng = new Rng(seed);
  const out: Memory[] = [];
  for (const t of story) {
    const noted = (): boolean => writer !== 'code' && rng.next() < writer;
    const add = (p: Planted, whole: boolean): void =>
      void out.push({ text: p.text, at: t.at, space: t.space, bot: whole ? undefined : t.bot, key: p.key });
    for (const p of t.planted) {
      const kind = p.key.split(':')[0];
      // A phrase of L12 rule 5 makes a row at once, for the whole space. The rest waits for the digest job, which writes
      // the bot's own journal. With the register, decisions and promises are rows of the space too.
      if (p.flagged) add(p, true);
      else if (noted()) add(p, share === 'words' || (share === 'decisions' && kind !== 'fact'));
    }
    if (t.said !== undefined && noted()) add(t.said, share !== 'own');
    for (const s of t.steps) if (s.planted !== undefined && noted()) add(s.planted, false);
    if (writer !== 'code')
      out.push({
        text: `Talked about: ${t.text.slice(0, 60)}`,
        at: t.at,
        space: t.space,
        bot: t.bot,
        key: '',
      });
  }
  return out;
}

export function play(
  story: readonly Turn[],
  model: (turn: number) => ModelFacts,
  writerModel: ModelFacts,
  d: Design,
  seed = 9,
): Played {
  const rng = new Rng(seed);
  // Its own numbers, so that a design with a core differs from one without in nothing else.
  const coreRng = new Rng(seed + 1);
  const sessions = new Map<number, Session>();
  const register = new Map<number, Map<string, Line>>();
  const core = new Map<string, Map<string, Line>>();
  const out: Played = {
    outcomes: [],
    dollars: 0,
    compactions: 0,
    sessions: 0,
    requests: 0,
    tooLong: 0,
    largest: 0,
  };
  const cost = (m: ModelFacts, kept: number, written: number, fresh: number, output: number): void => {
    const all = kept + written + fresh;
    const f = m.dear !== undefined && all > m.dear.above ? m.dear.factor : 1;
    out.dollars +=
      (f * (kept * m.cacheRead + written * m.cacheWrite + fresh * m.newInput) + output * m.output) / 1e6;
  };
  const size = (s: Session): number => PREFIX + s.notesTokens + s.entries.reduce((a, e) => a + e.tokens, 0);

  /** What a writer makes of the notes so far and the turns that go. */
  const write = (s: Session, gone: readonly Entry[], cap: number): Line[] => {
    if (d.writer === 'code') {
      const lines: Line[] = [];
      let left = cap;
      for (const e of [...gone].reverse()) {
        const text = e.owner ? e.text : 'a tool was called';
        const tokens = Math.min(e.owner ? e.tokens : 12, 200);
        if (tokens > left) break;
        left -= tokens;
        lines.push({ key: `raw:${lines.length}`, text, tokens, at: e.turn, weight: 2 });
      }
      for (const l of s.notes)
        if (l.tokens <= left) {
          left -= l.tokens;
          lines.push(l);
        }
      return lines;
    }
    const by = new Map<string, Line>();
    for (const l of s.notes) if (rng.next() < d.writer) by.set(l.key, l);
    for (const e of gone) {
      for (const l of e.lines) if (rng.next() < d.writer) by.set(l.key, l);
      if (e.owner)
        by.set(`turn:${e.turn}`, {
          key: `turn:${e.turn}`,
          text: e.text.slice(0, 60),
          tokens: LINE,
          at: e.turn,
          weight: 1,
        });
    }
    // What has to go first: small talk, then the oldest facts, last of all decisions and promises.
    const lines = [...by.values()].sort((a, b) => b.weight - a.weight || b.at - a.at);
    let left = cap;
    return lines.filter((l) => (l.tokens <= left ? ((left -= l.tokens), true) : false));
  };
  const words = (gone: readonly Entry[], cap: number): Entry[] => {
    const kept: Entry[] = [];
    let left = cap;
    for (const e of [...gone].reverse())
      if (e.owner && e.tokens <= left) {
        left -= e.tokens;
        kept.unshift(e);
      }
    return kept;
  };
  const compact = (s: Session, l: Limits, m: ModelFacts, minEntries: number): void => {
    const before = size(s);
    cost(m, before, 0, 300, 500); // the flush turn
    // The last turns stay, but never fewer than the run in progress needs.
    let keep = 0;
    let from = s.entries.length;
    while (
      from > 0 &&
      (keep + (s.entries[from - 1] as Entry).tokens <= l.start.tail || s.entries.length - from < minEntries)
    )
      keep += (s.entries[--from] as Entry).tokens;
    const gone = s.entries.slice(0, from);
    const old = gone.reduce((a, e) => a + e.tokens, 0) + s.notesTokens;
    // A writer reads at most what its class makes use of; longer input goes in parts.
    cost(
      writerModel,
      0,
      0,
      old + 800 * Math.ceil(old / 48_000),
      Math.min(l.start.log, Math.max(300, old / 8)),
    );
    const own = words(gone, l.start.words);
    s.notes = write(s, gone, l.start.log);
    s.notesTokens = s.notes.reduce((a, x) => a + x.tokens, 0);
    s.entries = [...own, ...s.entries.slice(from)];
    out.compactions++;
  };

  for (const [i, t] of story.entries()) {
    const m = model(i);
    const l = d.limits(m);
    let s = sessions.get(t.thread);
    // Tokens that the provider still has in its cache.
    let cached = PREFIX;
    if (s === undefined || t.at - s.last > 30) {
      out.sessions++;
      const kept = s === undefined ? [] : s.entries.filter((e) => e.turn >= 0 && e.owner !== undefined);
      let notes: Line[] = [];
      let last: Entry[] = [];
      if (s !== undefined) {
        const turns = [...new Set(kept.map((e) => e.turn))].slice(-2);
        last = kept
          .filter((e) => turns.includes(e.turn) && (e.owner || e.lines.length > 0 || e.text !== ''))
          .map((e) => (e.owner ? e : { ...e, tokens: Math.min(e.tokens, 450) }));
        const all = s.entries.reduce((a, e) => a + e.tokens, 0) + s.notesTokens;
        notes = write(s, s.entries, Math.min(DIGEST, l.start.log + l.start.words));
        if (d.writer !== 'code') cost(writerModel, 0, 0, Math.min(all, 60_000) + 800, 1_000);
      }
      s = {
        notes,
        notesTokens: notes.reduce((a, x) => a + x.tokens, 0),
        entries: last,
        last: t.at,
        model: m.name,
      };
      if (out.sessions === 1) cached = 0;
      sessions.set(t.thread, s);
      cached = t.at - (story[i - 1]?.at ?? -99) > m.cacheMinutes ? 0 : cached;
    } else {
      cached =
        s.model === m.name && t.at - s.last <= m.cacheMinutes
          ? size(s)
          : t.at - (story[i - 1]?.at ?? -99) > m.cacheMinutes
            ? 0
            : PREFIX;
      if (size(s) + t.tokens > l.between) {
        compact(s, l, m, 0);
        cached = Math.min(cached, PREFIX);
      }
    }
    s.model = m.name;
    s.entries.push({
      tokens: t.tokens,
      text: t.text,
      owner: true,
      turn: i,
      lines: t.planted.map((p) => lineOf(p, i)),
    });

    // What code puts beside the new message.
    const found = d.recall?.(t.text, t.at, t.bot, t.space).slice(0, d.items ?? 6) ?? [];
    const reg = register.get(t.thread) ?? new Map<string, Line>();
    register.set(t.thread, reg);
    let left = REGISTER;
    const shown = d.register
      ? [...reg.values()]
          .sort((a, b) => b.at - a.at)
          .filter((x) => (x.tokens <= left ? ((left -= x.tokens), true) : false))
      : [];

    if (t.probe !== undefined) {
      const p = t.probe;
      const context = [...s.notes.map((x) => x.text), ...s.entries.map((e) => e.text)].join('\n');
      const recalled = found.map((x) => x.text).join('\n');
      let room = CORE;
      const always = [...(core.get(t.space)?.values() ?? [])]
        .sort((a, b) => b.at - a.at)
        .filter((x) => {
          if (x.tokens > room) return false;
          room -= x.tokens;
          return true;
        });
      const rows = [...shown, ...always].map((x) => x.text).join('\n');
      const by = context.includes(p.value)
        ? 'context'
        : rows.includes(p.value)
          ? 'register'
          : recalled.includes(p.value)
            ? 'recall'
            : 'none';
      const all = `${context}\n${recalled}\n${rows}`;
      const o: Outcome = {
        probe: p,
        front: by !== 'none',
        reason: p.reason === undefined || all.includes(p.reason),
        old: by === 'none' && p.old.some((x) => all.includes(x)),
        by,
      };
      out.outcomes.push(o);
      d.onProbe?.({ context, recalled, rows }, i, o);
    }
    if (d.core !== undefined) {
      const mine = core.get(t.space) ?? new Map<string, Line>();
      core.set(t.space, mine);
      for (const p of [...t.planted, ...(t.said === undefined ? [] : [t.said])])
        if (d.core.test(p.key) && (p.flagged || coreRng.next() < d.caught)) mine.set(p.key, lineOf(p, i));
    }
    for (const p of t.planted) {
      const w = weightOf(p);
      if (
        (w === 3 || p.old.length > 0 || p.key.startsWith('preference')) &&
        (p.flagged || rng.next() < d.caught)
      )
        reg.set(p.key, lineOf(p, i));
    }
    if (t.said !== undefined && rng.next() < d.caught) reg.set(t.said.key, lineOf(t.said, i));

    const volatile = VOLATILE + ((d.items ?? 6) - 6) * LINE + (d.register ? REGISTER - left : 0);
    const request = (output: number): void => {
      const now = size(s);
      const kept = Math.min(cached, now);
      cost(m, kept, now - kept, volatile, output);
      cached = now;
      out.requests++;
      out.largest = Math.max(out.largest, now + volatile);
      if (now + volatile > Math.min(m.window - 2_000, m.maxInput ?? Infinity)) out.tooLong++;
    };
    for (const [k, step] of t.steps.entries()) {
      request(100);
      const one = Math.min(step.tokens, Math.max(1_000, l.oneResult));
      s.entries.push({
        tokens: one + 100,
        text: step.planted?.text ?? '',
        owner: false,
        turn: i,
        lines: step.planted === undefined ? [] : [lineOf(step.planted, i)],
      });
      if (size(s) > l.within) {
        compact(s, l, m, Math.min(2, k + 1));
        cached = Math.min(cached, PREFIX);
      }
    }
    request(t.answer);
    s.entries.push({
      tokens: t.answer,
      text: t.said?.text ?? '',
      owner: false,
      turn: i,
      lines: t.said === undefined ? [] : [lineOf(t.said, i)],
    });
    s.last = t.at;
  }
  return out;
}

/** The limits of L05 rule 28 as they stand, for any model. */
export function fixed(m: ModelFacts): Limits {
  const early = m.window * 0.7;
  return {
    hard: m.window,
    between: Math.min(FIXED.between, early),
    within: Math.min(FIXED.within, early),
    start: START,
    oneResult: 20_000,
    pictures: Infinity,
    talks: true,
    part: Infinity,
    why: { between: 'fixed', within: 'fixed' },
  };
}
/** The common habit: carry everything until the window is nearly full. */
export function late(m: ModelFacts): Limits {
  const top = Math.min(m.window, m.maxInput ?? Infinity) * 0.7;
  return { ...fixed(m), between: top, within: top };
}
