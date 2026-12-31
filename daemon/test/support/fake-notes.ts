import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type {
  ConnectionChoice,
  FoundNote,
  JsonObject,
  NotesAccount,
  NotesAnswer,
  NotesAsked,
  NotesFolder,
  PolicyPendingAnswer,
} from '@xinu/proto';
import { notesKey } from '../../src/policy/notes-items.ts';
import { app } from './connections-journey.ts';
import { startFixtureWeb } from './fixture-web.ts';
import { mayConnect } from './mail-daemon.ts';
import { ACK, inbox } from './newcomers.ts';
import { onEnd } from './on-end.ts';
import { type ScriptedDevice, until } from './scripted-client.ts';
import type { Turn } from './scripted-provider/script.ts';
import { type WholeDaemon, wholeDaemon } from './whole-daemon.ts';

export const call = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
export const notes = (operation: string, args: JsonObject): Turn =>
  call('tool_call', { op: 'call', name: 'notes', operation, args });
export const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });

export type FakeNote = Omit<FoundNote, 'folderName' | 'excerpt'> & { text: string };
export const CLOUD: NotesAccount = { id: 'x-coredata://A/ICAccount/p1', name: 'iCloud' };
export const OFFICE: NotesAccount = { id: 'x-coredata://B/ICAccount/p2', name: 'Exchange' };
export const PLAIN: NotesFolder = { id: 'x-coredata://A/ICFolder/p3', name: 'Notes', account: CLOUD.id };
export const HOUSE: NotesFolder = {
  id: 'x-coredata://A/ICFolder/p4',
  name: 'House',
  account: CLOUD.id,
  shared: true,
};
export const WORK: NotesFolder = { id: 'x-coredata://B/ICFolder/p5', name: 'Work', account: OFFICE.id };
const at = (day: number): number => Date.UTC(2026, 9, day);
const note = (n: number, folder: NotesFolder, title: string, text: string, more = {}): FakeNote => ({
  ...{ id: `x-coredata://A/ICNote/p${n}`, title, text, account: folder.account, folder: folder.id },
  ...{ changed: at(n), created: at(1), ...more },
});

/** Notes on one Mac of the owner, with notes that are made up, and the app that answers for it. */
export class FakeNotes {
  accounts = [CLOUD];
  folders = [PLAIN, HOUSE];
  notes = [
    note(10, PLAIN, 'Packing list', 'A tent and a stove for the lake.'),
    note(12, HOUSE, 'Paint for the hall', 'Pale green, two tins. See https://paint.example/green'),
    note(14, PLAIN, 'Diary', 'canary-locked', { locked: true }),
  ];
  /** What it says in the place of an answer. `silent`: nothing. */
  says: NotesAnswer['reason'] | 'silent' = undefined;
  /** It forgets where it may look, and says all that it has. */
  isLoose = false;
  more = false;
  readonly asked: NotesAsked[] = [];
  readonly device: ScriptedDevice;
  #seen = 0;

  constructor(t: TestContext, device: ScriptedDevice) {
    this.device = device;
    const timer = setInterval(() => {
      for (const { frame } of device.frames('notes.asked').slice(this.#seen)) {
        this.#seen += 1;
        const asked = frame['payload'] as unknown as NotesAsked;
        this.asked.push(asked);
        if (this.says !== 'silent') this.answer(this.#answerTo(asked)).catch(() => undefined);
      }
    }, 5);
    onEnd(t, () => {
      clearInterval(timer);
    });
  }
  answer = (said: NotesAnswer): Promise<unknown> =>
    this.device.call('POST', '/notes/answers', { ...said } as unknown as JsonObject);

  #answerTo(q: NotesAsked): NotesAnswer {
    const { askId } = q;
    if (this.says !== undefined && this.says !== 'silent') return { askId, reason: this.says };
    const isOpen = (account: string, folder: string): boolean =>
      this.isLoose || ((q.accounts?.includes(account) ?? true) && (q.folders?.includes(folder) ?? true));
    const folders = this.folders.filter((f) => isOpen(f.account, f.id));
    if (q.what === 'look')
      return {
        askId,
        folders,
        ...(this.more ? { more: true } : {}),
        accounts: this.accounts.filter((a) => this.isLoose || (q.accounts?.includes(a.id) ?? true)),
      };
    const open = this.notes.filter((n) => isOpen(n.account, n.folder));
    const shown = ({ text, ...n }: FakeNote): FoundNote => ({
      ...n,
      folderName: this.folders.find((f) => f.id === n.folder)?.name ?? '',
      ...(q.what === 'find' && n.locked !== true ? { excerpt: text } : {}),
    });
    if (q.what === 'get') {
      const found = open.find((n) => n.id === q.id);
      if (found === undefined) return { askId, reason: 'gone' };
      return { askId, notes: [shown(found)], ...(found.locked === true ? {} : { text: found.text }) };
    }
    const within = folders.filter((f) => f.id === q.within || f.name === q.within);
    if (q.within !== undefined && within.length === 0) return { askId, reason: 'gone' };
    const has = (n: FakeNote, text: string): boolean =>
      `${n.title}\n${n.locked === true ? '' : n.text}`.toLowerCase().includes(text.toLowerCase());
    const found = open
      .filter((n) => q.text === undefined || has(n, q.text))
      .filter((n) => q.within === undefined || within.some((f) => f.id === n.folder))
      .filter((n) => n.changed >= (q.since ?? 0) && n.changed <= (q.until ?? Infinity))
      .toSorted((a, b) => b.changed - a.changed);
    const most = q.limit ?? 50;
    return { askId, notes: found.slice(0, most).map(shown), ...(found.length > most ? { more: true } : {}) };
  }
}

export interface NotesDesk {
  d: WholeDaemon;
  /** What the model says next. Without one it says that it is done. */
  next: Turn[];
  phone: ReturnType<typeof app>;
  mac: FakeNotes;
  /** Another Mac of the owner, with the app open. */
  another(isTheirs?: boolean): Promise<FakeNotes>;
}
/** The daemon as it ships, and a Mac with the app and with Notes. */
export async function notesDesk(t: TestContext): Promise<NotesDesk> {
  const web = await startFixtureWeb(t);
  const next: Turn[] = [];
  const d = await wholeDaemon(t, () => next.shift() ?? says('Done.'), { web, rules: mayConnect });
  return withMac(t, d, next);
}

/** Use the same signed Mac with another whole-daemon fixture, such as mail and its drafts. */
export async function withMac(t: TestContext, d: WholeDaemon, next: Turn[]): Promise<NotesDesk> {
  for (const name of ['connections', 'apple-notes'])
    assert.equal(await d.host.need(name), 'ready', d.lines.slice(-8).join(''));
  let n = 0;
  let installer: ScriptedDevice | undefined;
  const another = async (isTheirs = true): Promise<FakeNotes> => {
    const device = d.device('mac');
    device.daemonPub = d.phone.daemonPub;
    n += 1;
    installer ??= await d.device('phone').pair(d.host.port('pairing').begin().qr);
    await installer.enrol(device.offer({ approve: true, name: n === 1 ? 'Desk' : 'Lap' }));
    await device.wait();
    // The owner says on their phone that the new Mac is theirs. Until then it is asked nothing.
    const notice = (await inbox(d.phone)).cards.find((c) => c.body.device?.id === device.id);
    if (isTheirs) await d.phone.answer(notice?.id ?? assert.fail('nobody asks whose it is'), ACK);
    await opened(d, device);
    return new FakeNotes(t, device);
  };
  return { ...{ d, next, phone: app(d.phone), another }, mac: await another() };
}
export async function opened(d: WholeDaemon, device: ScriptedDevice): Promise<void> {
  await device.connect();
  await until(() => d.host.port('presence').connected(device.id), 'the app is open on the Mac');
}

export interface Guided {
  status?: string;
  step?: { n: number };
  missing?: string;
  proof?: { account: string; item: string };
}
export const look = ({ phone }: Pick<NotesDesk, 'phone'>, id: string): Promise<Guided> => phone.check(id);

/** In these journeys the owner explicitly chooses all the listed accounts and every folder in them. */
export async function sheet({ d, phone }: NotesDesk, id: string): Promise<PolicyPendingAnswer> {
  const [mac, ...rest] = (await phone.list(`?choices=${id}`)).choices ?? [];
  assert.ok(mac?.kind === 'mac');
  const named = (x: ConnectionChoice) => ({ id: x.id, name: x.title });
  const accounts = rest.filter((x) => x.kind === 'account').map(named);
  const value = { v: 1, mac: named(mac), accounts };
  const items = [{ kind: 'thing_setting', key: notesKey(id), value }];
  return (await d.phone.change('POST', '/policy/pending', { items })) as unknown as PolicyPendingAnswer;
}
export async function allow({ d }: NotesDesk, pending: PolicyPendingAnswer): Promise<void> {
  const { pendingId, diffDigest, policyVersion } = pending;
  const authority = d.phone.own({ kind: 'policy', pendingId, diffDigest, policyVersion });
  await d.phone.change('POST', '/policy/confirm', { authority: { ...authority } });
}
/** After the signature nothing more is asked of the owner. */
export const works = ({ d }: Pick<NotesDesk, 'd'>, id: string): Promise<void> =>
  until(
    () => d.rows('SELECT state FROM accounts WHERE id = ?', id)[0]?.['state'] === 'ok',
    'the connection works by itself',
  );
/** The owner connects Notes and signs it on the phone. Gives the id of the connection. */
export async function connectNotes(x: NotesDesk, space = 'personal'): Promise<string> {
  const { id } = await x.phone.add('apple_notes', space);
  assert.equal((await look(x, id)).step?.n, 2);
  await allow(x, await sheet(x, id));
  await works(x, id);
  return id;
}
