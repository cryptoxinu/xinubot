import type { Json } from '@xinu/proto';
import type { RedactEdit, RedactHit, RedactKind, RedactPlace, Redactor } from '../ports.ts';
import { KeptList, type KeptWords, type Span } from './kept.ts';
import { reading, remembered } from './remembered.ts';
import {
  IN_A_QUOTED_VALUE,
  PATTERNS,
  PLACEHOLDERS,
  SECRET_NAMES,
  STAND_IN,
  placeholder,
} from './patterns.ts';
import { type Held, type Whose, WithheldList } from './withheld.ts';

export interface Found {
  start: number;
  end: number;
  kind: RedactKind;
}

function findAll(text: string): Found[] {
  const found: Found[] = [];
  for (const { kind, find, accept } of PATTERNS) {
    for (const m of text.matchAll(find)) {
      const secret = m.groups?.['s'] ?? m.groups?.['q'] ?? m.groups?.['a'] ?? m.groups?.['e'] ?? m[0];
      if (accept?.(secret, m) === false) continue;
      const start = m.index + (secret === m[0] ? 0 : m[0].lastIndexOf(secret));
      found.push({ start, end: start + secret.length, kind });
    }
  }
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  // Overlapping finds become one, so that no rest of a longer secret stays behind.
  const merged: Found[] = [];
  for (const f of found) {
    const last = merged.at(-1);
    if (last !== undefined && f.start < last.end) last.end = Math.max(last.end, f.end);
    else merged.push({ ...f });
  }
  return merged;
}

/** The parts between two stand-ins are short and often the same. */
const findInShort = remembered(findAll);
const SHORT = 200;
// Validation may inspect the same note several times in one synchronous reading.
// Only raw pattern matches are shared. Each caller still applies its own exceptions.
const findInNote = remembered(findAll, 4);
const NOTE = 16_384;

/** How often what is left of a text is searched again. More only happens in text made for it, which goes as a whole. */
const ROUNDS = 8;

/**
 * Finds every secret, by its place in `text`. A placeholder parts the text for good: what stands on its two sides is
 * read apart, until no part holds anything to find. So the parts that stay are the parts of the output, and cleaning
 * the output again finds nothing. A stand-in of the vault parts it too, and the words in it are read as a part.
 */
export const secretsIn = (text: string): Found[] => reading(() => search(text));
function search(text: string): Found[] {
  const found: Found[] = [];
  const look = (start: number, end: number, round: number): void => {
    if (start === end) return;
    const part = text.slice(start, end);
    const find = part.length <= SHORT ? findInShort : part.length <= NOTE ? findInNote : findAll;
    const here = find(part).map((f) => ({
      ...f,
      ...{ start: start + f.start, end: start + f.end },
    }));
    const [first] = here;
    if (first === undefined) return;
    if (round === ROUNDS) return void found.push({ start, end, kind: first.kind });
    let at = start;
    for (const f of here) {
      look(at, f.start, round + 1);
      found.push(f);
      at = f.end;
    }
    look(at, end, round + 1);
  };
  let at = 0;
  for (const [start, end] of borders(text)) {
    look(at, start, 1);
    at = end;
  }
  look(at, text.length, 1);
  return found;
}

/** Where a placeholder stands, and the two ends of each stand-in. */
function borders(text: string): [start: number, end: number][] {
  const found = [...text.matchAll(PLACEHOLDERS)].map((m): [number, number] => [
    m.index,
    m.index + m[0].length,
  ]);
  for (const m of text.matchAll(STAND_IN)) {
    const inner = m.index + m[0].length;
    const end = text.indexOf(']', inner);
    found.push([m.index, inner], [end, end + 1]);
  }
  return found.sort((a, b) => a[0] - b[0]);
}

/** Finds secrets by their form. The same input always gives the same output, and its output holds nothing to find. */
export class PatternRedactor implements Redactor {
  readonly #kept = new KeptList();
  readonly #withheld = new WithheldList();

  /** The owner has said that these words are no secret. What it gives back takes the word back (L80, rule 14). */
  keep(words: KeptWords): () => void {
    return this.#kept.add(words);
  }
  isKept(text: string, at: Span, thread?: string): boolean {
    return this.#kept.has(text, at, thread);
  }

  withhold(held: Held): () => void {
    return this.#withheld.add(held);
  }
  withoutWithheld<T>(value: T, whose: Whose, whole?: 'args'): T {
    return this.#withheld.without(value, whose, whole);
  }

  stopsInside(text: string, whose: Whose): boolean {
    return IN_A_QUOTED_VALUE.test(text) || this.#withheld.stopsIn(text, whose);
  }

  redact(
    text: string,
    place?: RedactPlace,
    whose: Whose = { thread: null },
  ): { text: string; hits: RedactHit[]; edits: RedactEdit[] } {
    const counts = new Map<RedactKind, number>();
    const edits: RedactEdit[] = [];
    let out = '';
    let at = 0;
    const held = place === 'log' ? this.#withheld.inLog(text) : this.#withheld.in(text, whose);
    const inVault = held.map((w) => ({ ...w, kind: 'password' as const, vault: true }));
    const found = secretsIn(text)
      .filter((f) => !inVault.some((w) => w.start < f.end && f.start < w.end))
      .map((f) => ({ ...f, text: placeholder(f.kind), vault: false }));
    for (const { start, end, kind, text: put, vault } of [...found, ...inVault].sort(
      (a, b) => a.start - b.start,
    )) {
      if (this.isKept(text, { start, end })) continue;
      out += text.slice(at, start) + put;
      at = end;
      edits.push({ start, end, length: put.length, ...(vault ? { vault: true as const } : {}) });
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
    }
    return { text: out + text.slice(at), hits: hitList(counts), edits };
  }

  redactJson(
    given: Json,
    place?: RedactPlace,
    whose: Whose = { thread: null },
  ): { value: Json; hits: RedactHit[] } {
    const counts = new Map<RedactKind, number>();
    // What is withheld knows which field says something, and a secret by its form is one in every field.
    const v = place === 'log' ? given : this.withoutWithheld(given, whose);
    if (v !== given && JSON.stringify(v) !== JSON.stringify(given)) counts.set('password', 1);
    const add = (kind: RedactKind, n = 1): void => {
      counts.set(kind, (counts.get(kind) ?? 0) + n);
    };
    const text = (s: string): string => {
      const r = this.redact(s, place, place === 'log' ? { thread: null } : null);
      for (const h of r.hits) add(h.kind, h.count);
      return r.text;
    };
    const walk = (value: Json): Json => {
      if (typeof value === 'string') return text(value);
      if (typeof value === 'number') {
        // A card number can arrive as a number.
        const cleaned = Number.isInteger(value) && value >= 1e12 ? text(String(value)) : '';
        return cleaned.startsWith('[') ? cleaned : value;
      }
      if (Array.isArray(value)) return value.map(walk);
      if (value === null || typeof value !== 'object') return value;
      return Object.fromEntries(
        Object.entries(value).map(([name, inner]) => {
          const known = SECRET_NAMES.find((n) => n.name.test(name));
          if (known === undefined) return [text(name), walk(inner)];
          const { kind, accept, numbers } = known;
          // A value is judged by what is left of it, so that it gets the same verdict once it is clean.
          const isSecret = (v: string): boolean => {
            const left = v.replace(PLACEHOLDERS, ' ').replace(/\[vault: [^\][\n]{0,400}\]/g, ' ');
            return (
              left.trim() !== '' && accept?.(left) !== false && !this.isKept(v, { start: 0, end: v.length })
            );
          };
          const hide = (v: Json): Json => {
            if (Array.isArray(v)) return v.map(hide);
            const secret = typeof v === 'string' ? isSecret(v) : typeof v === 'number' && numbers === true;
            if (!secret) return walk(v);
            add(kind);
            return placeholder(kind);
          };
          return [text(name), hide(inner)];
        }),
      );
    };
    return { value: walk(v), hits: hitList(counts) };
  }
}

const hitList = (counts: Map<RedactKind, number>): RedactHit[] =>
  [...counts].map(([kind, count]) => ({ kind, count }));
