import assert from 'node:assert/strict';
import { cpSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { ErrandCard, ErrandValue, JsonObject } from '@xinu/proto';
import { calls } from '../../documents/support/talk.ts';
import { testChrome } from '../../support/browser-lab.ts';
import { type FixtureWeb, startFixtureWeb } from '../../support/fixture-web.ts';
import { HostMemory } from '../../support/host-memory.ts';
import { until } from '../../support/model-lab.ts';
import { mandateApp } from '../../support/mandate-app.ts';
import type { Turn } from '../../support/scripted-provider/script.ts';
import { tempRoot } from '../../support/temp-store.ts';
import { type WholeDaemon, wholeDaemon } from '../../support/whole-daemon.ts';
import { laysChanging } from './changing.ts';
import { laysForms } from './forms.ts';
import { laysLong } from './long.ts';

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
  /** What the last call has shown of the page itself. */
  outline(): string;
  card(): ErrandCard;
  cardId(): string;
  answers(answer: JsonObject): Promise<JsonObject>;
  /** The owner fills in the gaps by the words on them, and ticks the box or not. */
  fills(values: Record<string, Omit<ErrandValue, 'field'>>, submit?: boolean, again?: true): Promise<void>;
  signs(): Promise<void>;
  run(): string;
  errand(): Record<string, unknown>;
  releases(): string[];
  story(): string;
  /** Waits until the owner has something new before them, and says what there was when nothing came. */
  comes(what: string, is: () => boolean): Promise<void>;
  /** The state in which a run ends that went on after the owner's answer. */
  ends(runId: string): Promise<string>;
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
  open = (
    address: string,
    purpose = 'Apply for the job',
    more: (d: ErrandDay) => JsonObject = () => ({}),
  ): Turn => this.#late((d) => calls('errand', { op: 'open', address, purpose, ...more(d) }));
  ask = (): Turn => this.does('ask');
  fill = (): Turn => this.does('fill');
  /** `before`: what happens between the last look and the call. */
  press = (op: 'step' | 'submit', label: string, before: (d: ErrandDay) => void = () => undefined): Turn =>
    this.does(op, (d) => {
      before(d);
      const { map } = d.page();
      const c = map.controls.find((x) => x.label.includes(label)) ?? assert.fail(JSON.stringify(map));
      return { snapshotId: map.snapshotId, ref: c.ref };
    });
}
export const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });

/** More than one day of a test uses. */
const NONCES = 1000;
type Again = NonNullable<NonNullable<Parameters<typeof wholeDaemon>[2]>['again']>;
/** The data folder and the Mac as they are at this moment, which is what a cut of the power would leave. */
export function leftAt(t: TestContext, d: ErrandDay): Again {
  const root = tempRoot(t);
  cpSync(d.root, root, {
    recursive: true,
    // The ways into a daemon that runs, the room that it holds free, and what Chrome holds on to are made anew.
    filter: (from) => {
      const s = lstatSync(from);
      return !s.isSocket() && !s.isSymbolicLink() && from !== join(d.root, 'run', 'spare');
    },
  });
  const { memory, secrets, vault } = d.mac;
  return {
    ...{ root, secrets: Object.fromEntries(secrets) },
    mac: { memory: HostMemory.from(memory.kept()), vault },
  };
}

/** The daemon with every part that ships, a real Chrome on invented forms, a scripted model and the owner's phone. */
export async function errandDay(
  t: TestContext,
  make: (bot: Bot) => Turn[],
  /** What a daemon that was killed has left, and the sites that it was at. */
  after?: { web: FixtureWeb; again: Again; phone?: WholeDaemon['phone'] },
  /** As those of `wholeDaemon`. */
  rules?: () => void,
): Promise<ErrandDay> {
  const web = after?.web ?? (await startFixtureWeb(t));
  if (after === undefined) {
    laysForms(web);
    laysChanging(web);
    laysLong(web);
  }
  const bot = new Bot();
  const d = (await wholeDaemon(t, make(bot), {
    ...{ web, browser: testChrome(web), forms: true },
    ...(after === undefined ? {} : { again: after.again }),
    ...(rules === undefined ? {} : { rules }),
  })) as ErrandDay;
  bot.now = d;
  d.web = web;
  // To the phone it is the same daemon at another port. It never says a number twice.
  if (after?.phone !== undefined) {
    const { id, epoch, daemonPub, hostTag, sign, approve } = after.phone;
    Object.assign(d.phone, { id, epoch, daemonPub, hostTag, sign, approve });
    for (let i = 0; i < NONCES; i += 1) d.phone.nonce();
  }
  for (const part of ['bots', 'browser', 'trackers', 'errands'])
    assert.equal(await d.host.need(part), 'ready', part);
  const app = mandateApp(d, d.phone);
  const raw = (step: Record<string, unknown>): string =>
    new TextDecoder().decode(d.host.port('blobs').readNow(String(step['result_blob'])) ?? undefined);
  /** Everything that a test which failed has to say. */
  d.story = () =>
    [
      ...d.rows('SELECT id, state, step, plan FROM errands').map((e) => JSON.stringify(e).slice(0, 1500)),
      ...d.rows('SELECT state, state_reason, needs FROM runs').map((r) => JSON.stringify(r)),
      ...d
        .rows("SELECT kind, status, result_blob FROM steps WHERE kind = 'tool' ORDER BY id")
        .map((x) => `${String(x['status'])} ${x['result_blob'] === null ? '-' : raw(x).slice(0, 1200)}`),
      ...d.lines.slice(-12),
    ].join('\n');
  d.comes = (what, is) =>
    // The engine looks three times, the last after 30 seconds, before it says that nobody knows.
    until(what, is, 80_000).catch((e: unknown) => assert.fail(`${String(e)}\n${d.story()}`));
  d.ends = async (runId) => {
    const state = (): string => String(d.rows('SELECT state FROM runs WHERE id = ?', runId)[0]?.['state']);
    await d.comes('the end of the run', () => !['queued', 'running', 'needs_owner'].includes(state()));
    return state();
  };
  const results = (): Shown[] =>
    d
      .rows("SELECT result_blob FROM steps WHERE kind = 'tool' AND result_blob IS NOT NULL ORDER BY id DESC")
      .flatMap((step) => {
        const { result } = JSON.parse(raw(step)) as { result: { content: { text: string }[] } };
        try {
          return [JSON.parse(result.content[0]?.text ?? '') as Shown];
        } catch {
          return [];
        }
      });
  d.told = () => results()[0] ?? assert.fail(`the tool has said nothing\n${d.story()}`);
  d.page = () =>
    results().find((x) => (x as Partial<Shown>).map !== undefined) ??
    assert.fail(`no page was read\n${d.story()}`);
  d.outline = () => {
    const [step] = d.rows(
      "SELECT result_blob FROM steps WHERE kind = 'tool' AND result_blob IS NOT NULL ORDER BY id DESC",
    );
    const { result } = JSON.parse(raw(step ?? {})) as { result: { content: { text: string }[] } };
    return result.content[1]?.text ?? '';
  };
  const row = (): Record<string, unknown> =>
    d.rows("SELECT id, body FROM cards WHERE kind = 'errand' ORDER BY created_at DESC, id DESC")[0] ??
    assert.fail(`no card of a form: ${JSON.stringify(results()[0])} ${d.lines.slice(-8).join('')}`);
  d.card = () => JSON.parse(String(row()['body'])) as ErrandCard;
  d.cardId = () => String(row()['id']);
  d.answers = (answer) => d.phone.change('POST', `/cards/${d.cardId()}/answer`, { answer });
  d.fills = async (values, submit, again) => {
    const { gaps, record } = d.card();
    const all = [...gaps, ...(record?.lines ?? [])];
    const given = Object.entries(values).map(([label, v]) => ({
      field:
        all.find((g) => g.label.includes(label))?.field ??
        assert.fail(`${label} is not on the card\n${d.story()}`),
      ...v,
    }));
    await d.answers({
      ...{ kind: 'edit', rev: record?.rev ?? 0, values: given },
      ...(submit === undefined ? {} : { submit }),
      ...(again === undefined ? {} : { again }),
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
