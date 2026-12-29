import type { MessageBlock } from '@xinu/proto';
import { SPACES } from '../bots/names.ts';
import { clockTime, dayOf, ownerZone } from '../engine/zone.ts';
import { ownWords } from '../memory/pass/own-words.ts';
import type { Reminders } from '../scheduler/reminders.ts';
import { audienceOf, automationsWhere } from '../scheduler/rows.ts';
import type { Tx } from '../store/index.ts';
import { holdsSecret } from '../vault/short.ts';
import { collectionsIn, liveRows } from '../trackers/rows.ts';
import type { Finds } from './book.ts';
import type { Candidate } from './types.ts';
import { daysApart, plusDays } from './words.ts';

const DAY = 86_400_000;
interface Sample {
  kind: 'reminder' | 'ask' | 'tracker';
  text: string;
  at: number;
}
const keyOf = (text: string) => text.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();

/** Only a reminder can result from a repeat. Words once spoken never become instructions to a scheduled agent. */
export function repeats(samples: Sample[], space: string, now: number, zone: string): Candidate[] {
  const byText = new Map<string, Sample[]>();
  for (const s of samples) {
    // The sample is in message order. A clock put back can leave a future date in it.
    if (s.kind === 'ask' && s.at > now) continue;
    const key = keyOf(s.text);
    if (!/[a-z]/.test(key) || s.text.length > 450 || holdsSecret(s.text)) continue;
    const group = byText.get(key) ?? [];
    group.push(s);
    byText.set(key, group);
  }
  const out: Candidate[] = [];
  for (const [key, group] of byText) {
    const [a, b, c] = group.sort((x, y) => y.at - x.at);
    if (!a || !b || !c) continue;
    const day = (s: Sample) => dayOf(s.at, zone).name;
    const gap = daysApart(day(b), day(a));
    if (gap < 1 || gap > 31 || daysApart(day(c), day(b)) !== gap || now - a.at > (gap + 1) * DAY) continue;
    const time = clockTime(a.at, zone);
    const every = 'FREQ=DAILY;INTERVAL=' + String(gap);
    const at = plusDays(day(a), gap) + 'T' + time;
    const often = gap === 1 ? 'daily' : gap === 7 ? 'weekly' : 'every ' + String(gap) + ' days';
    const text = a.kind === 'ask' ? 'Ask about: ' + a.text : a.text;
    out.push({
      kind: 'repeat',
      space,
      key,
      alike: key,
      title: ('Remind you ' + often + ' at ' + time + '?').slice(0, 200),
      why: (text + ' — three times at the same interval.').slice(0, 400),
      fields: { repeat: { text, at, every } },
      from: [{ kind: 'reminder', label: text.slice(0, 200) }],
      showsAt: now,
      endsAt: now + 7 * DAY,
      labels: { spaces: [space], private: true, privateSources: [], untrusted: false },
    });
  }
  return out;
}

export function noticeRepeats(t: Tx, finds: Finds, reminders: Reminders, now: number): void {
  const from = now - 100 * DAY;
  for (const space of SPACES) {
    const samples: Sample[] = [];
    const already = new Set<string>();
    for (const s of automationsWhere(
      t,
      "space=? AND provenance='user' AND slug LIKE 'r-%' AND (created_at>=? OR enabled=1)",
      [space, from],
    )) {
      if (audienceOf(t, s) !== 'space' || s.labels.untrusted) continue;
      const what = reminders.about(t, s);
      if (what.text === null || what.last === 'removed') continue;
      if (what.trigger?.kind === 'cron' && s.enabled) already.add(keyOf(what.text));
      if (what.trigger?.kind === 'once')
        samples.push({ kind: 'reminder', text: what.text, at: what.trigger.at });
    }
    for (const c of collectionsIn(t, space)) {
      if (c.schema.private) continue;
      for (const row of liveRows(t, c))
        if (row.origin === 'owner' && !row.labels.untrusted && row.updatedAt >= from)
          samples.push({ kind: 'tracker', text: 'Update ' + c.slug, at: row.updatedAt });
    }
    for (const m of t
      .prepare(
        `SELECT m.blocks,m.created_at FROM messages m JOIN threads th ON th.id=m.thread_id
 WHERE th.space=? AND th.private_to IS NULL AND m.origin='owner' AND m.role='owner' AND m.source='owner'
 AND m.created_at>=? ORDER BY m.n DESC LIMIT 500`,
      )
      .all([space, from])) {
      const text = ownWords(JSON.parse(String(m['blocks'])) as MessageBlock[]).trim();
      if (text.split(/\s+/).length >= 3 && !/^remind me\b/i.test(text))
        samples.push({ kind: 'ask', text, at: Number(m['created_at']) });
    }
    for (const c of repeats(samples, space, now, ownerZone(t))) if (!already.has(c.key)) finds.offer(t, c);
  }
}
