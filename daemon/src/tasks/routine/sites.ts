import { sha256Hex } from '@xinu/proto/signing';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { AutomationId } from '../../scheduler/automation.ts';
import type { TaskAutomation } from '../../scheduler/forms.ts';
import type { Holds } from '../../scheduler/holds.ts';
import { stateAccount } from '../../scheduler/occurrences.ts';
import { findAutomation } from '../../scheduler/rows.ts';
import type { Tx } from '../../store/index.ts';
import { behind, remember } from '../../tools/schedule/notices.ts';
import type { Proposed } from '../rules/acts.ts';
import { type HeldRule, verdictOf } from '../rules/before.ts';
import type { TaskJson } from '../schema/types.ts';

/** The question of a routine that code does alone: the owner wants to be asked before it goes to a place. */
export const ASKS_SITE = 'automation_asks_site';
/** One answer for each rule and place. It holds the card while it is asked, and then the yes. */
const STREAM = 'task_site:';
const YES = 'yes';
const WAITS = 'It waits for your yes before it looks there.';

interface Parts {
  clock: Clock;
  /** Null: this start has no scheduler. */
  holds: () => Holds | null;
}
interface Question {
  stream: string;
  words: string;
  host: string;
}

/** The same call that a model makes for a page, so that the rules say the same of both. */
const opening = (url: string): Proposed => ({
  ...{ tool: 'web_fetch', operation: 'read', effect: 'read', risks: [], subject: null },
  ...{ target: { url }, payload: new Uint8Array(), account: null },
});
const streamOf = ({ task, rule }: HeldRule, origin: string): string =>
  STREAM + sha256Hex(JSON.stringify([task, rule.words, origin]));
const hostOf = (origin: string): string => URL.parse(origin)?.hostname ?? origin;

/**
 * What the owner's rules about sites say to a routine that code does alone, before anything is asked of a site (R-166). A
 * run of a model hears the same of each call. Nobody is here to be asked in the middle of a firing, so a place that wants a
 * yes is left out, and one card asks for it.
 */
export class SiteRules {
  readonly #p: Parts;
  constructor(p: Parts) {
    this.#p = p;
  }

  /** Why code may not open these for these tasks, in words for the owner. Null: it may. */
  why(
    t: Tx,
    at: { bot: string; a: TaskAutomation; tasks: readonly TaskJson[] },
    addresses: readonly string[],
  ): string | null {
    const id = { bot: at.bot, slug: at.a.slug };
    const held = at.tasks.map((json) => ({ json }));
    const questions = new Map<string, Question>();
    for (const url of addresses) {
      const said = verdictOf(
        held,
        opening(url),
        (rule, origin) => this.#answer(t, id, streamOf(rule, origin)) === YES,
      );
      if (said.is === 'refused') return `Your rule keeps it from there: “${said.rule.words}”.`;
      if (said.is === 'ok') continue;
      if (said.is !== 'asks') return WAITS;
      for (const x of said.rules)
        for (const origin of x.origins) {
          const stream = streamOf(x, origin);
          questions.set(stream, { stream, words: x.rule.words, host: hostOf(origin) });
        }
      if (questions.size === 0) return WAITS;
    }
    if (questions.size === 0) return null;
    this.#ask(t, id, at.a.name, [...questions.values()]);
    return WAITS;
  }

  /** "Go on" lets this routine look there from now on; "Stop here" pauses it, as the owner does elsewhere. */
  answered(t: Tx, cardId: string, action: string): void {
    if (action !== 'go_on' && action !== 'stop_here')
      throw new XinuError('unsupported', 'this notice has no such button');
    const id = behind(t, cardId);
    if (id === null) throw new XinuError('conflict', 'it is not there any more');
    if (action === 'stop_here') return void this.#p.holds()?.add(t, id, 'owner');
    t.prepare('UPDATE cursors SET position = ? WHERE account_id = ? AND position = ? AND stream GLOB ?').run([
      YES,
      stateAccount(id),
      cardId,
      `${STREAM}*`,
    ]);
  }

  #answer(r: Reader, id: AutomationId, stream: string): string | null {
    const row = r
      .prepare('SELECT position FROM cursors WHERE account_id = ? AND stream = ?')
      .get([stateAccount(id), stream]);
    return row === undefined ? null : String(row['position']);
  }

  /** What has an open card is not asked a second time. One that was put away without a yes is asked again. */
  #ask(t: Tx, id: AutomationId, name: string, all: readonly Question[]): void {
    const isOpen = t.prepare("SELECT 1 AS n FROM cards WHERE id = ? AND state = 'open'");
    const open = all.filter((q) => isOpen.get([this.#answer(t, id, q.stream) ?? '']) === undefined);
    const s = findAutomation(t, id);
    if (open.length === 0 || s === null) return;
    const hosts = [...new Set(open.map((q) => q.host))].join(', ');
    const rules = [...new Set(open.map((q) => `“${q.words}”`))].join(' ');
    const text = `“${name}” would look at ${hosts}, and you want to be asked before that: ${rules} It has not looked there. Shall it do so from now on?`;
    const card = this.#p.holds()?.tell(t, s, ASKS_SITE, text, ['go_on', 'stop_here', 'open']) ?? null;
    if (card === null) return;
    remember(t, this.#p.clock, s, card);
    for (const { stream } of open)
      t.prepare(
        'INSERT OR REPLACE INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)',
      ).run([stateAccount(s), stream, card, this.#p.clock.now()]);
  }
}
