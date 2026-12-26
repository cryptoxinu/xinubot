import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { ErrandCard, ErrandValue, JsonObject } from '@xinu/proto';
import { calls } from '../../documents/support/talk.ts';
import { testChrome } from '../../support/browser-lab.ts';
import { type FixtureWeb, startFixtureWeb } from '../../support/fixture-web.ts';
import { mandateApp } from '../../support/mandate-app.ts';
import type { Turn } from '../../support/scripted-provider/script.ts';
import { type WholeDaemon, wholeDaemon } from '../../support/whole-daemon.ts';
import { laysForms } from './forms.ts';

interface Shown {
  errandId: string;
  state: string;
  map: {
    snapshotId: string;
    puzzle: string;
    controls: { ref: string; label: string; class: string }[];
    fields: { id: string; label: string; now?: string }[];
  };
  gaps: { field: string; label: string }[];
  note?: string;
}
export interface ErrandDay extends WholeDaemon {
  web: FixtureWeb;
  /** The result of the last call of the tool. */
  told(): Shown;
  /** The last result that had a map of the page. */
  page(): Shown;
  card(): ErrandCard;
  cardId(): string;
  answers(answer: JsonObject): Promise<JsonObject>;
  /** The owner fills in the gaps by the words on them, and ticks the box or not. */
  fills(values: Record<string, Omit<ErrandValue, 'field'>>, submit?: boolean): Promise<void>;
  signs(): Promise<void>;
  run(): string;
  errand(): Record<string, unknown>;
  releases(): string[];
}

/** The turns of a scripted model that uses the tool as it is told to. */
export class Bot {
  now: ErrandDay | null = null;
  readonly #d = (): ErrandDay => this.now ?? assert.fail('it has not started');
  readonly #late = (make: (d: ErrandDay) => Turn): Turn => {
    const d = this.#d;
    return {
      get events() {
        return make(d()).events;
      },
    };
  };
  does(op: string, more: (d: ErrandDay) => JsonObject = () => ({})): Turn {
    return this.#late((d) => calls('errand', { op, errandId: String(d.errand()['id']), ...more(d) }));
  }
  open = (address: string, purpose = 'Apply for the job'): Turn =>
    calls('errand', { op: 'open', address, purpose });
  ask = (): Turn => this.does('ask');
  fill = (): Turn => this.does('fill');
  press = (op: 'step' | 'submit', label: string): Turn =>
    this.does(op, (d) => {
      const { map } = d.page();
      const c = map.controls.find((x) => x.label.includes(label)) ?? assert.fail(JSON.stringify(map));
      return { snapshotId: map.snapshotId, ref: c.ref };
    });
}
export const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });

/** The daemon with every part that ships, a real Chrome on invented forms, a scripted model and the owner's phone. */
export async function errandDay(t: TestContext, make: (bot: Bot) => Turn[]): Promise<ErrandDay> {
  const web = await startFixtureWeb(t);
  laysForms(web);
  const bot = new Bot();
  const d = (await wholeDaemon(t, make(bot), { web, browser: testChrome(web) })) as ErrandDay;
  bot.now = d;
  d.web = web;
  for (const part of ['bots', 'browser', 'trackers', 'errands'])
    assert.equal(await d.host.need(part), 'ready', part);
  const app = mandateApp(d, d.phone);
  const results = (): Shown[] =>
    d
      .rows("SELECT result_blob FROM steps WHERE kind = 'tool' AND result_blob IS NOT NULL ORDER BY id DESC")
      .flatMap((step) => {
        const bytes = d.host.port('blobs').readNow(String(step['result_blob']));
        const { result } = JSON.parse(new TextDecoder().decode(bytes ?? undefined)) as {
          result: { content: { text: string }[] };
        };
        try {
          return [JSON.parse(result.content[0]?.text ?? '') as Shown];
        } catch {
          return [];
        }
      });
  d.told = () => results()[0] ?? assert.fail('the tool has said nothing');
  d.page = () =>
    results().find((x) => (x as Partial<Shown>).map !== undefined) ?? assert.fail('no page was read');
  const row = (): Record<string, unknown> =>
    d.rows("SELECT id, body FROM cards WHERE kind = 'errand' ORDER BY created_at DESC, id DESC")[0] ??
    assert.fail(`no card of a form: ${JSON.stringify(results()[0])} ${d.lines.slice(-8).join('')}`);
  d.card = () => JSON.parse(String(row()['body'])) as ErrandCard;
  d.cardId = () => String(row()['id']);
  d.answers = (answer) => d.phone.change('POST', `/cards/${d.cardId()}/answer`, { answer });
  d.fills = async (values, submit) => {
    const { gaps, record } = d.card();
    const all = [...gaps, ...(record?.lines ?? [])];
    const given = Object.entries(values).map(([label, v]) => ({
      field: all.find((g) => g.label.includes(label))?.field ?? assert.fail(`${label} is not on the card`),
      ...v,
    }));
    await d.answers({
      ...{ kind: 'edit', rev: record?.rev ?? 0, values: given },
      ...(submit === undefined ? {} : { submit }),
    });
  };
  d.signs = async () => {
    const { offer, gaps } = d.card();
    await app.confirm(app.sign(offer ?? assert.fail(`nothing to sign: ${JSON.stringify(gaps)}`)));
  };
  d.run = () =>
    String(d.rows('SELECT id FROM runs WHERE parent_id IS NULL ORDER BY id DESC LIMIT 1')[0]?.['id']);
  d.errand = () =>
    d.rows('SELECT * FROM errands ORDER BY created_at DESC, id DESC')[0] ?? assert.fail('no errand');
  d.releases = () =>
    d
      .rows('SELECT kind, state FROM errand_releases ORDER BY n')
      .map((r) => `${String(r['kind'])} ${String(r['state'])}`);
  return d;
}
/** What the owner types on the sheet of the form for a job. */
export const ANSWERS = {
  'Full name': { text: 'Robin Lark' },
  Email: { text: 'robin@example.net' },
  'Why do you want': { text: 'I like birds.' },
} as const;
