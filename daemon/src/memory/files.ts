import type { Checked, HomeFile, HomeRepo } from '../bots/home-repo.ts';
import { ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import { dayIn } from './dates.ts';
import { reaches, withoutLines } from './forget.ts';
import { NONE_VALUE } from './ledger.ts';
import { journalText } from './notes.ts';
import { STATES } from './pass/decide.ts';
import { withoutNames } from './pass/own-words.ts';
import { phrasesIn } from './pass/phrases.ts';
import { predicateOf, spoken } from './predicates.ts';
import { holdsSecret } from './secrets.ts';
import { UNSPACED } from './tombstones.ts';
import type { Stems } from './retrieve/stems.ts';
import type { Fact, Reader } from './types.ts';

const LEAST = 4;

/** The value as people write it, whatever its case and spaces, and not inside another word. */
const written = (value: string): RegExp => {
  const border = (c: string | undefined, sign: string): string =>
    UNSPACED.test(c ?? '') ? '' : `(?${sign}[\\p{L}\\p{N}])`;
  const text = value.trim();
  return new RegExp(
    `${border(text[0], '<!')}${text
      .split(/\s+/)
      .map((w) => w.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&'))
      .join('\\s+')}${border(text.at(-1), '!')}`,
    'giu',
  );
};

/**
 * A file that a bot begins with and that holds the old value word for word gets the new one in the same step (rule 10),
 * and a correction of how a bot works stands in its `corrections.md` (rule 9).
 */
export function correctFiles(t: Tx, home: HomeRepo, old: Fact, now: Fact, at: number): void {
  const view = home.view(t);
  if (view === null || now.origin !== 'owner') return;
  const files: HomeFile[] = [];
  /** The same without the lines of the old value, for a new value that may not stand there. */
  const shorter: HomeFile[] = [];
  if (old.value.trim().length >= LEAST && old.value !== NONE_VALUE)
    for (const path of view.list('')) {
      // What was written down on a day stays as it was said.
      if (!reaches(path, old.scope) || path.includes('/journal/') || path.endsWith('/corrections.md'))
        continue;
      const text = view.read(path) ?? '';
      const without = withoutLines(path, text, [{ text: old.value, space: old.space }]);
      if (without === text) continue;
      const over = now.value === NONE_VALUE;
      files.push({ path, text: over ? without : text.replace(written(old.value), () => now.value) });
      shorter.push({ path, text: without });
    }
  const bot = /^bot:([^@]+)@/.exec(now.scope)?.[1];
  if (bot !== undefined && view.read(`bots/${bot}/BOT.yaml`) !== null) {
    const path = `bots/${bot}/corrections.md`;
    const zone = ownerZone(t);
    const time = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit' });
    const said = `${dayIn(at, zone)} ${spoken(now.predicate)}: ${now.value}, not ${old.value}`;
    const line = journalText({
      ...{ time: time.format(at), space: now.space ?? '', text: said },
      ...{ sources: now.source === null ? [] : [now.source], origin: 'owner' },
    });
    const longer = { path, text: `${view.read(path) ?? ''}${line}\n` };
    files.push(longer);
    shorter.push(longer);
  }
  if (files.length === 0) return;
  const change = { verb: 'edit', actor: { kind: 'system', job: 'correction' }, origin: 'owner' } as const;
  try {
    t.savepoint(() => home.commitIn(t, { ...change, files }));
  } catch (e) {
    if (!(e instanceof XinuError) || e.code !== 'invalid_argument') throw e;
    home.commitIn(t, { ...change, files: shorter });
  }
}

/**
 * Whether a text speaks of something sensitive, or says what is kept as such. It is rather said once too often: then the
 * text stays with the bot that was told (R-292).
 */
export const speaksSensitive = (r: Reader, stems: Stems, text: string): boolean =>
  stems.predicates(withoutNames(text)).some((p) => (predicateOf(p)?.sensitive ?? null) !== null) ||
  !checkSensitive(r, stems, text).ok;

/**
 * Whether what the owner said stays with the one bot, whatever else speaks for sharing it (R-291, R-292): they say so
 * themselves ("only you"), or it holds a secret, something sensitive or what only some bots know. One reader for many texts.
 */
export function staysWithOne(r: Reader): (said: string) => boolean {
  let known: RegExp[] | null = null;
  const kept = (): RegExp[] =>
    (known ??= r
      .prepare(
        "SELECT DISTINCT value FROM facts WHERE valid_to IS NULL AND (sensitivity = 'sensitive' OR known_to IS NOT NULL)",
      )
      .all()
      .map((f) => String(f['value']))
      .filter((v) => v.trim().length >= LEAST && v !== NONE_VALUE)
      .map(written));
  return (said) =>
    phrasesIn(said, { answersBot: false }).some((p) => p.class === 'only_you') ||
    holdsSecret(said) ||
    // Without its state, which a pattern for all places in a text keeps between two looks.
    kept().some((v) => said.search(v) >= 0);
}

/** Files that stand in every prompt hold nothing sensitive, whoever writes them (rule 4). */
export function checkSensitive(r: Reader, stems: Stems, text: string): Checked {
  const known = r
    .prepare("SELECT DISTINCT value FROM facts WHERE sensitivity = 'sensitive' AND valid_to IS NULL")
    .all()
    .map((f) => String(f['value']))
    .filter((v) => v.length >= LEAST && v !== NONE_VALUE);
  for (const line of text.split('\n')) {
    if (holdsSecret(line)) return { ok: false, reason: 'a line holds a password, a code or a key' };
    if (line.trim() === '' || line.startsWith('#')) continue;
    const named =
      STATES.test(line) &&
      stems.predicates(withoutNames(line)).some((p) => (predicateOf(p)?.sensitive ?? null) !== null);
    if (named || known.some((v) => written(v).test(line)))
      return {
        ok: false,
        reason:
          'a line says something sensitive, and this text goes with every request. Tell it to a bot instead, which keeps it for itself',
      };
  }
  return { ok: true };
}
