import type { ComputerChallenge } from '@xinu/proto';
import { XinuError } from '../../src/errors.ts';
import type {
  ChangeNote,
  ComputerId,
  ComputerInfo,
  ComputerSource,
  ComputerTab,
  FrameMeta,
  InputEvent,
  LookCheck,
  NarrowScope,
  OwnerTarget,
  Sink,
  StreamWant,
  Subscription,
  Viewer,
} from '../../src/computers/types.ts';
import type { Clock } from '../../src/ports.ts';

export const SCREEN: ComputerId = 'cmp_scripted_work';
/** The id of the nth tab. */
export const tabId = (n: number): `lse_${string}` => `lse_${String(n).padStart(26, '0')}`;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
/** One tab as a test plays it. */
export interface PlayedTab {
  at: `lse_${string}`;
  origin: string;
  path: string;
  /** Somebody is signed in there. */
  signedIn: boolean;
  /** The name of the site as code knows it. */
  name: string;
  runId?: string;
  challenge?: { key: string; box: Box };
  /** What an event at this place hits; the page itself without one. */
  fields: (Box & Partial<OwnerTarget>)[];
}
interface Open {
  id: ComputerId;
  viewer: Viewer;
  want: StreamWant;
  sink: Sink;
}

/**
 * A computer of which a test plays the pages: it keeps every event that reached it and what is pressed, and its pictures
 * come only when the test paints one. It counts what a real one would capture.
 */
export class ScriptedSource implements ComputerSource {
  readonly source = 'scripted';
  readonly tools = ['screen'];
  readonly clock: Clock;
  readonly infos = new Map<ComputerId, ComputerInfo>();
  tabs: PlayedTab[] = [];
  /** The tab of the last act. */
  front: string = tabId(1);
  /** What reached the computer, in order, and from whom. */
  readonly got: { by: 'owner' | 'agent' | 'code'; what: string }[] = [];
  readonly down = new Set<string>();
  readonly open = new Set<Open>();
  /** Every subscription that there ever was. */
  subscribed = 0;
  painted = 0;
  isFrozen = false;
  /** What a hand-back finds; what was typed and the tabs of the owner, by themselves. */
  left: LookCheck['why'] = [];
  notes: Pick<ChangeNote, 'before' | 'after'> = { before: [], after: [] };
  /** Something that happens while the computer is being frozen, or while an event is on its way. */
  freezing: () => Promise<void> = () => Promise.resolve();
  arriving: (e: InputEvent) => Promise<void> = () => Promise.resolve();
  looking: () => Promise<void> = () => Promise.resolve();
  picture: (() => Promise<Uint8Array | null>) | null = null;
  #told: ((c: ComputerInfo) => void)[] = [];

  constructor(clock: Clock) {
    this.clock = clock;
    this.infos.set(SCREEN, {
      ...{ id: SCREEN, source: 'scripted', space: 'work', name: 'Work browser', machine: 'This Mac' },
      ...{ state: 'awake', size: { width: 1280, height: 800, scale: 1 } },
    });
    this.tab(1);
  }

  // -- What a test does with it

  tab(n: number, o: Partial<PlayedTab> = {}): PlayedTab {
    const site = `site-${n}.example`;
    const tab = {
      ...{ at: tabId(n), origin: `https://${site}`, path: '/', signedIn: false, name: site, fields: [] },
      ...o,
    };
    this.tabs = [...this.tabs.filter((t) => t.at !== tab.at), tab];
    return tab;
  }
  at(at: string = this.front): PlayedTab {
    const tab = this.tabs.find((t) => t.at === at);
    if (tab === undefined) throw new XinuError('not_found', 'this is no tab of this computer');
    return tab;
  }
  change(o: Partial<ComputerInfo>, id: ComputerId = SCREEN): void {
    const now = { ...this.#one(id), ...o };
    if (o.work === undefined && 'work' in o) delete now.work;
    this.infos.set(id, now);
    for (const fn of this.#told) fn(now);
  }
  /** The run is at work in the tab in front. */
  works(runId: string | null, bot = 'primary'): void {
    if (runId !== null) this.at().runId = runId;
    this.change(runId === null ? ({ work: undefined } as never) : { work: { bot, runId } });
  }
  /** A picture for everybody who looks at this tab. Gives how many captures there were. */
  paint(data: string | Uint8Array = 'picture', o: Partial<FrameMeta> & { at?: string } = {}): number {
    const { at = this.front, ...meta } = o;
    const seen = [...this.open].filter((s) => (s.want.at ?? this.front) === at);
    this.painted += seen.length;
    const bytes = typeof data === 'string' ? Buffer.from(data) : data;
    for (const s of seen)
      s.sink(
        {
          ...{ n: 0, t: this.clock.now(), gen: 0, width: 1280, height: 800, key: false },
          ...{ origin: this.at(at).origin, sensitive: false, secureFocus: false, ...meta },
        },
        bytes,
      );
    return seen.length;
  }
  /** An act of the bot's, as the tool of a source does it: through the gate of the computer. */
  acted(what: string): void {
    if (this.isFrozen) throw new Error(`the bot acted while everything had to stand still: ${what}`);
    this.got.push({ by: 'agent', what });
  }
  of(by: 'owner' | 'agent'): string[] {
    return this.got.filter((g) => g.by === by).map((g) => g.what);
  }

  // -- What the view asks of it

  #one(id: ComputerId): ComputerInfo {
    const info = this.infos.get(id);
    if (info === undefined) throw new XinuError('not_found', 'there is no such computer');
    return info;
  }
  list(): ComputerInfo[] {
    return [...this.infos.values()];
  }
  start(id: ComputerId): Promise<ComputerInfo> {
    const { state, reason } = this.#one(id);
    if (state === 'unavailable')
      return Promise.reject(new XinuError(reason ?? 'unreachable', 'it cannot start'));
    this.got.push({ by: 'code', what: 'start' });
    this.change({ state: 'awake' }, id);
    return Promise.resolve(this.#one(id));
  }
  stop(id: ComputerId): Promise<void> {
    if (this.#one(id).work !== undefined)
      return Promise.reject(new XinuError('conflict', 'a bot is at work in it'));
    this.got.push({ by: 'code', what: 'stop' });
    this.change({ state: 'asleep' }, id);
    return Promise.resolve();
  }
  subscribe(id: ComputerId, viewer: Viewer, want: StreamWant, sink: Sink): Subscription {
    this.#one(id);
    if (want.at !== undefined) this.at(want.at);
    this.subscribed += 1;
    const s: Open = { id, viewer, want, sink };
    this.open.add(s);
    return {
      want: (w) => void (s.want = w),
      keyframe: () => void this.got.push({ by: 'code', what: 'keyframe' }),
      close: () => void this.open.delete(s),
    };
  }
  async freeze(_id: ComputerId, gen: number): Promise<void> {
    this.isFrozen = true;
    this.got.push({ by: 'code', what: `freeze ${gen}` });
    await this.freezing();
  }
  thaw(_id: ComputerId, gen: number): Promise<void> {
    this.isFrozen = false;
    this.got.push({ by: 'code', what: `thaw ${gen}` });
    return Promise.resolve();
  }
  allowed(_id: ComputerId, scope: NarrowScope, e: InputEvent, o: { at?: string; signed: boolean }): boolean {
    const tab = this.at(o.at);
    if (scope === 'public') return !tab.signedIn;
    if (tab.challenge === undefined || (tab.signedIn && !o.signed)) return false;
    return !('x' in e) || within(tab.challenge.box, e);
  }
  scopeKey(_id: ComputerId, scope: NarrowScope, at?: string): string | null {
    const tab = this.at(at);
    if (scope === 'challenge') return tab.challenge?.key ?? null;
    return tab.signedIn ? null : `${tab.at} ${tab.origin}`;
  }
  challenge(_id: ComputerId, at?: string): ComputerChallenge | null {
    const tab = this.at(at);
    return tab.challenge === undefined ? null : { at: tab.at, name: tab.name, signed: tab.signedIn };
  }
  also(_id: ComputerId, at?: string): ComputerTab[] {
    const shown = this.at(at);
    return this.tabs
      .filter((t) => t !== shown && t.runId !== undefined && t.runId === shown.runId)
      .map((t) => ({ at: t.at, name: t.name }));
  }
  tabOf(_id: ComputerId, runId: string): string | null {
    const own = this.tabs.filter((t) => t.runId === runId);
    return (own.find((t) => t.at === this.front) ?? own[0])?.at ?? null;
  }
  still(): Promise<Uint8Array | null> {
    this.painted += 1;
    return this.picture?.() ?? Promise.resolve(null);
  }
  target(_id: ComputerId, at: string | undefined, e: InputEvent): OwnerTarget {
    const [began, tab] = [this.at(at), this.at()];
    const page = { origin: tab.origin, path: tab.path, role: 'document', label: '', secret: false };
    const field = 'x' in e ? tab.fields.find((f) => within(f, e)) : tab.fields[0];
    const { origin, path, role, label, secret } = { ...page, ...field };
    return { origin, path, role, label, secret, otherTab: began !== tab };
  }
  async input(_id: ComputerId, e: InputEvent): Promise<void> {
    await this.arriving(e);
    if (e.kind === 'pointer') this.#press(e.button ?? 'left', e.phase);
    if (e.kind === 'key') this.#press(e.code, e.down ? 'down' : 'up');
    const what =
      e.kind === 'text'
        ? `text ${e.text}`
        : e.kind === 'key'
          ? `key ${e.code} ${e.down ? 'down' : 'up'}`
          : `${e.kind === 'pointer' ? e.phase : 'scroll'} ${e.x},${e.y}`;
    this.got.push({ by: 'owner', what });
  }
  #press(what: string, phase: 'down' | 'move' | 'up'): void {
    if (phase === 'down') this.down.add(what);
    if (phase === 'up') this.down.delete(what);
  }
  releaseAll(): Promise<void> {
    this.down.clear();
    return Promise.resolve();
  }
  async lookCheck(): Promise<LookCheck> {
    await this.looking();
    return { ok: this.left.length === 0, why: [...this.left] };
  }
  closeOwnerItems(): Promise<void> {
    this.got.push({ by: 'code', what: `close ${this.left.join(' ')}` });
    this.left = [];
    return Promise.resolve();
  }
  note(_id: ComputerId, fromGen: number): Promise<ChangeNote> {
    return Promise.resolve({ fromGen, toGen: fromGen, ...this.notes });
  }
  onChange(fn: (c: ComputerInfo) => void): void {
    this.#told.push(fn);
  }
}

const within = (b: Box, e: { x: number; y: number }): boolean =>
  e.x >= b.x && e.y >= b.y && e.x < b.x + b.width && e.y < b.y + b.height;
