import type { Json } from '@xinu/proto';
import type { RedactEdit, RedactHit, RedactKind, Redactor } from '../ports.ts';
import { PATTERNS, PLACEHOLDERS, SECRET_NAMES, STAND_IN, placeholder } from './patterns.ts';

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

/** How often what is left of a text is searched again. More only happens in text made for it, which goes as a whole. */
const ROUNDS = 8;

/**
 * Finds every secret, by its place in `text`. A placeholder parts the text for good: what stands on its two sides is
 * read apart, until no part holds anything to find. So the parts that stay are the parts of the output, and cleaning
 * the output again finds nothing. A stand-in of the vault parts it too, and the words in it are read as a part.
 */
export function secretsIn(text: string): Found[] {
  const found: Found[] = [];
  const search = (start: number, end: number, round: number): void => {
    if (start === end) return;
    const here = findAll(text.slice(start, end)).map((f) => ({
      ...f,
      ...{ start: start + f.start, end: start + f.end },
    }));
    const [first] = here;
    if (first === undefined) return;
    if (round === ROUNDS) return void found.push({ start, end, kind: first.kind });
    let at = start;
    for (const f of here) {
      search(at, f.start, round + 1);
      found.push(f);
      at = f.end;
    }
    search(at, end, round + 1);
  };
  let at = 0;
  for (const [start, end] of borders(text)) {
    search(at, start, 1);
    at = end;
  }
  search(at, text.length, 1);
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
  readonly #kept = new Map<string, number>();

  /** The owner has said that this text is no secret. What it gives back takes the word back (L80, rule 14). */
  keep(text: string): () => void {
    this.#kept.set(text, (this.#kept.get(text) ?? 0) + 1);
    let there = true;
    return () => {
      if (!there) return;
      there = false;
      const left = (this.#kept.get(text) ?? 1) - 1;
      if (left > 0) this.#kept.set(text, left);
      else this.#kept.delete(text);
    };
  }

  /** Whether this is, or is a whole part of, a text that the owner has said is no secret. */
  isKept(secret: string): boolean {
    // A pattern can take the full stop of the sentence with the value.
    const bare = secret.replace(/[.,;:!?)"'”]+$/, '');
    return this.#holds(secret) || (bare !== secret && bare !== '' && this.#holds(bare));
  }

  #holds(secret: string): boolean {
    for (const text of this.#kept.keys()) {
      for (let at = text.indexOf(secret); at >= 0; at = text.indexOf(secret, at + 1)) {
        const around = [text[at - 1], text[at + secret.length]];
        if (!around.some((c) => c !== undefined && /[\p{L}\d]/u.test(c))) return true;
      }
    }
    return false;
  }

  redact(text: string): { text: string; hits: RedactHit[]; edits: RedactEdit[] } {
    const counts = new Map<RedactKind, number>();
    const edits: RedactEdit[] = [];
    let out = '';
    let at = 0;
    for (const { start, end, kind } of secretsIn(text)) {
      if (this.#kept.size > 0 && this.isKept(text.slice(start, end))) continue;
      const put = placeholder(kind);
      out += text.slice(at, start) + put;
      at = end;
      edits.push({ start, end, length: put.length });
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
    }
    return { text: out + text.slice(at), hits: hitList(counts), edits };
  }

  redactJson(v: Json): { value: Json; hits: RedactHit[] } {
    const counts = new Map<RedactKind, number>();
    const add = (kind: RedactKind, n = 1): void => {
      counts.set(kind, (counts.get(kind) ?? 0) + n);
    };
    const text = (s: string): string => {
      const r = this.redact(s);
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
            return left.trim() !== '' && accept?.(left) !== false && !this.isKept(v);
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

/** Moves an offset of the old text into the new one. One inside a removed part goes to that end of the placeholder. */
export function moveOffset(offset: number, edits: readonly RedactEdit[], side: 'start' | 'end'): number {
  let shift = 0;
  for (const e of edits) {
    if (offset >= e.end && !(offset === e.end && e.start === e.end)) shift += e.length - (e.end - e.start);
    else if (offset > e.start) return e.start + shift + (side === 'end' ? e.length : 0);
    else break;
  }
  return offset + shift;
}
