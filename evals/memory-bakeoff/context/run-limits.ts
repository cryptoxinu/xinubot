/** The limits that the rule yields, then cost and kept information against the fixed limits: `node context/run-limits.ts`. */
import { mean } from '../metrics.ts';
import { fixed, late, play, type Design, type Played } from './engine.ts';
import { FACTS, WRITER } from './models.ts';
import { limits } from './rule.ts';
import { buildStory } from './story.ts';

const ways: Record<string, Design['limits']> = {
  rule: (m) => limits(m, WRITER, { ratio: 1.05 }),
  fixed,
  late,
};
console.log(
  '| Model | Hard | Between turns | held by | Within a run | held by | Start after a compaction | One result | Talks |',
);
for (const m of FACTS) {
  const l = limits(m, WRITER, { ratio: 1.05 });
  console.log(
    `| ${m.name} | ${l.hard} | ${l.between} | ${l.why.between} | ${l.within} | ${l.why.within} | ${l.start.log + l.start.words + l.start.tail} | ${l.oneResult} | ${l.talks ? 'yes' : 'no'} |`,
  );
}
const stories = (process.argv[2] === 'held' ? [201, 202, 203] : [1, 2, 3]).map((seed) =>
  buildStory({ weeks: 13, seed }),
);
console.log(
  '\n| Model | Limits | Dollars a week | Compactions a week | Largest request | Too long | Value in front, same thread |',
);
for (const m of FACTS)
  for (const [name, f] of Object.entries(ways)) {
    const r: Played[] = stories.map((s, k) =>
      play(s, () => m, WRITER, { name, limits: f, writer: 0.9, register: false, caught: 0 }, 20 + k),
    );
    const per = (g: (p: Played) => number): number => mean(r.map(g)) / 13;
    const same = r
      .flatMap((p) => p.outcomes.filter((o) => o.probe.where === 'same thread'))
      .map((o) => +o.front);
    console.log(
      `| ${m.name} | ${name} | ${per((p) => p.dollars).toFixed(2)} (${r.map((p) => (p.dollars / 13).toFixed(2)).join(', ')}) | ${per((p) => p.compactions).toFixed(1)} | ${Math.max(...r.map((p) => p.largest))} | ${r.reduce((a, p) => a + p.tooLong, 0)} | ${(100 * mean(same)).toFixed(0)} |`,
    );
  }
