import type { Checked, HomeFile, HomeRepo } from '../bots/home-repo.ts';
import { ownerZone } from '../engine/zone.ts';
import type { Tx } from '../store/index.ts';
import { dayIn } from './dates.ts';
import { reaches, withoutLines } from './forget.ts';
import { NONE_VALUE } from './ledger.ts';
import { journalText } from './notes.ts';
import { STATES } from './pass/decide.ts';
import { predicateOf, spoken } from './predicates.ts';
import type { Stems } from './retrieve/stems.ts';
import type { Fact, Reader } from './types.ts';

const LEAST = 4;

/** The value as people write it, whatever its case and spaces, and not inside another word. */
const written = (value: string): RegExp =>
  new RegExp(
    `(?<![\\p{L}\\p{N}])${value
      .trim()
      .split(/\s+/)
      .map((w) => w.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&'))
      .join('\\s+')}(?![\\p{L}\\p{N}])`,
    'giu',
  );

/**
 * A file that a bot begins with and that holds the old value word for word gets the new one in the same step (rule 10),
 * and a correction of how a bot works stands in its `corrections.md` (rule 9).
 */
export function correctFiles(t: Tx, home: HomeRepo, old: Fact, now: Fact, at: number): void {
  const view = home.view(t);
  if (view === null || now.origin !== 'owner') return;
  const files: HomeFile[] = [];
  if (old.value.trim().length >= LEAST && old.value !== NONE_VALUE)
    for (const path of view.list('')) {
      // What was written down on a day stays as it was said.
      if (!reaches(path, old.scope) || path.includes('/journal/') || path.endsWith('/corrections.md'))
        continue;
      const text = view.read(path) ?? '';
      const next =
        now.value === NONE_VALUE
          ? withoutLines(text, [old.value])
          : text.replace(written(old.value), () => now.value);
      if (next !== text) files.push({ path, text: next });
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
    files.push({ path, text: `${view.read(path) ?? ''}${line}\n` });
  }
  if (files.length > 0)
    home.commitIn(t, { verb: 'edit', files, actor: { kind: 'system', job: 'correction' }, origin: 'owner' });
}

/** Files that stand in every prompt hold nothing sensitive, whoever writes them (rule 4). */
export function checkSensitive(r: Reader, stems: Stems, text: string): Checked {
  const known = r
    .prepare("SELECT DISTINCT value FROM facts WHERE sensitivity = 'sensitive' AND valid_to IS NULL")
    .all()
    .map((f) => String(f['value']))
    .filter((v) => v.length >= LEAST && v !== NONE_VALUE);
  for (const line of text.split('\n')) {
    if (line.trim() === '' || line.startsWith('#')) continue;
    const named = stems.predicates(line).find((p) => (predicateOf(p)?.sensitive ?? null) !== null);
    if ((named !== undefined && STATES.test(line)) || known.some((v) => written(v).test(line)))
      return {
        ok: false,
        reason:
          'a line says something sensitive, and this text goes with every request. Tell it to a bot instead, which keeps it for itself',
      };
  }
  return { ok: true };
}
