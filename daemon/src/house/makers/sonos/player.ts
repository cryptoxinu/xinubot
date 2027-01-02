import type { Json } from '@xinu/proto';
import { ConnectionError } from '../../../connections/oauth.ts';
import type { NearAsk, NearCheck, NearQuestion } from '../../accounts.ts';
import { type Node, allOf, escaped, readXml, textOf } from './xml.ts';

// The control interface that each speaker of Sonos has on the network at home: SOAP over plain HTTP, as the speaker
// describes it itself under /xml/. The maker does not promise it to anybody.

/** Asks the speaker with this id. It is found anew by its announcement; no address of an answer is ever used. */
export type AskPlayer = (
  ref: string,
  q: NearQuestion & { volume?: number; unmute?: boolean },
  what: NearAsk,
  affected?: readonly Membership[],
) => Promise<{ status: number; body: Json }>;

/** The rooms and the coordinator checked before a group act. A join has two such groups. */
export interface Membership {
  lead: string;
  refs: readonly string[];
}

const SERVICES = {
  AVTransport: '/MediaRenderer/AVTransport/Control',
  RenderingControl: '/MediaRenderer/RenderingControl/Control',
  ZoneGroupTopology: '/ZoneGroupTopology/Control',
  ContentDirectory: '/MediaServer/ContentDirectory/Control',
} as const;
type Service = keyof typeof SERVICES;
/** The maker allows no more in one household. An answer that names more of them is made up. */
export const MOST_SPEAKERS = 32;
/** An act has to leave time to look what became of it when its answer is lost. */
const ACT_MS = 1_800;

/** The speaker understood, and did not do it. */
export class PlayerSaidNo extends Error {
  readonly code: number;
  constructor(code: number) {
    super(`the speaker said no: ${code}`);
    this.code = code;
  }
}

/** A group's leader has this in front of its id as the source of each of the others. */
const FOLLOWS = 'x-rincon:';
/** Streams of a station. What a playlist or a service of music plays begins otherwise. */
const RADIO =
  /^(?:x-sonosapi-(?:stream|radio|hls|hls-static)|x-rincon-mp3radio|hls-radio|aac|x-sonosapi-rtrecent):/;
export const isRadio = (uri: string): boolean => RADIO.test(uri);
/** What is put into the queue before it plays: a playlist, an album, or one title. */
const QUEUED =
  /^(?:x-rincon-(?:cpcontainer|playlist)|x-sonos-(?:http|spotify)|x-file-cifs|file:\/\/\/jffs\/settings\/savedqueues\.rsq#\d)/;
export const queueOf = (ref: string): string => `x-rincon-queue:${ref}#0`;

export interface Source {
  uri: string;
  /** Undefined: it plays its own. Else the id of the one that it follows. */
  follows?: string;
  /** As the station calls itself. */
  station?: string;
}
export type Transport = 'playing' | 'paused' | 'changing';
export interface Track {
  /** A follower reports its leader's URI and a placeholder track number. */
  position: number | null;
  title?: string;
  by?: string;
}
/** A favourite of the owner that can be started: a station, or what goes into the queue. */
export interface Saved {
  title: string;
  uri: string;
  meta: string;
}
export interface Member {
  ref: string;
  name: string;
}
export interface Group {
  lead: string;
  members: Member[];
}

const REF = /^RINCON_[0-9A-Za-z]{10,40}$/;
export const isRef = (v: string | undefined): v is string => v !== undefined && REF.test(v);

function question(
  service: Service,
  action: string,
  args: Record<string, string>,
  what: NearAsk,
): NearQuestion {
  const type = `urn:schemas-upnp-org:service:${service}:1`;
  const inside = Object.entries(args).map(([k, v]) => `<${k}>${escaped(v)}</${k}>`);
  const body =
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
    `<s:Body><u:${action} xmlns:u="${type}">${inside.join('')}</u:${action}></s:Body></s:Envelope>`;
  return {
    ...{ url: `http://home.invalid${SERVICES[service]}`, method: 'POST' },
    soap: { action: `"${type}#${action}"`, body, ...(what === 'act' ? { ms: ACT_MS } : {}) },
  };
}

function response(action: string, said: { status: number; body: Json }): Node {
  if (typeof said.body !== 'string') throw new ConnectionError('bad_answer');
  const read = readXml(said.body);
  if (said.status === 500) throw new PlayerSaidNo(Number(textOf(read, 'errorCode') ?? 0));
  const [answer] = allOf(read, `${action}Response`);
  // The owner can switch this interface off in the app of the maker. Then nothing here has a word for it.
  if (said.status !== 200 || answer === undefined) throw new ConnectionError('bad_answer');
  return answer;
}

function groupsIn(answer: Node): Group[] {
  const told = textOf(answer, 'ZoneGroupState');
  if (told === undefined) throw new ConnectionError('bad_answer');
  const groups = allOf(readXml(told), 'ZoneGroup').flatMap((g) => {
    const lead = g.attributes['Coordinator'];
    // The second one of a pair, and what hangs on a sound bar, is a part of the one that is seen.
    const members = g.children.flatMap(({ name, attributes: a }) =>
      name === 'ZoneGroupMember' && a['Invisible'] !== '1' && isRef(a['UUID'])
        ? [{ ref: a['UUID'], name: a['ZoneName'] ?? '' }]
        : [],
    );
    return isRef(lead) && members.length > 0 ? [{ lead, members }] : [];
  });
  if (groups.flatMap((g) => g.members).length > MOST_SPEAKERS) throw new ConnectionError('bad_answer');
  return groups;
}

/** A failed read here must never look like a refusal or a lost answer to the write. */
export function groupCheck(check: (groups: Group[]) => void): NearCheck {
  const action = 'GetZoneGroupState';
  return {
    question: question('ZoneGroupTopology', action, {}, 'question'),
    accept(said) {
      let groups: Group[] = [];
      try {
        if (said !== null) groups = groupsIn(response(action, said));
      } catch (e) {
        if (!(e instanceof PlayerSaidNo || e instanceof ConnectionError)) throw e;
      }
      check(groups);
    },
  };
}

// A missing or ambiguous source proves neither that the room is alone nor that it follows another.
function leaderIn(read: Node, ref: string): string | null {
  const sources = allOf(read, 'CurrentURI');
  const [uri] = sources;
  if (sources.length !== 1 || uri === undefined) return null;
  const name = uri.text.trim();
  if (!name.startsWith(FOLLOWS)) return ref;
  const lead = name.slice(FOLLOWS.length);
  return isRef(lead) && lead !== ref ? lead : null;
}

export function sourceCheck(ref: string, check: (lead: string | null) => Promise<void>): NearCheck {
  const action = 'GetMediaInfo';
  return {
    question: question('AVTransport', action, { InstanceID: '0' }, 'question'),
    accept(said) {
      let lead = null;
      try {
        if (said !== null) lead = leaderIn(response(action, said), ref);
      } catch (e) {
        if (!(e instanceof PlayerSaidNo || e instanceof ConnectionError)) throw e;
      }
      return check(lead);
    },
  };
}

function volumeIn(read: Node): number {
  const readings = allOf(read, 'CurrentVolume');
  const raw = readings[0]?.text.trim() ?? '';
  if (readings.length !== 1 || !/^[0-9]+$/u.test(raw) || Number(raw) > 100)
    throw new ConnectionError('bad_answer');
  return Number(raw);
}

export function volumeCheck(check: (volume: number | null) => void): NearCheck {
  const action = 'GetVolume';
  return {
    question: question('RenderingControl', action, { InstanceID: '0', Channel: 'Master' }, 'question'),
    accept(said) {
      let volume = null;
      try {
        if (said !== null) volume = volumeIn(response(action, said));
      } catch (e) {
        if (!(e instanceof PlayerSaidNo || e instanceof ConnectionError)) throw e;
      }
      check(volume);
    },
  };
}

/** One speaker, by its id. */
export class Player {
  readonly ref: string;
  readonly #ask: AskPlayer;

  constructor(ref: string, ask: AskPlayer) {
    [this.ref, this.#ask] = [ref, ask];
  }

  async #call(
    service: Service,
    action: string,
    args: Record<string, string>,
    affected?: readonly Membership[] | 'own',
    volume?: number,
  ): Promise<Node> {
    const what = affected === undefined ? 'question' : 'act';
    const q = question(service, action, args, what);
    const ask = volume === undefined ? q : { ...q, volume, unmute: action === 'SetMute' };
    const said = await this.#ask(this.ref, ask, what, affected === 'own' ? undefined : affected);
    return response(action, said);
  }
  #transport = (action: string, args: Record<string, string> = {}, affected?: readonly Membership[]) =>
    this.#call('AVTransport', action, { InstanceID: '0', ...args }, affected);
  #sound = (
    action: string,
    args: Record<string, string> = {},
    affected?: readonly Membership[] | 'own',
    volume?: number,
  ) => {
    const fields = { InstanceID: '0', Channel: 'Master', ...args };
    return this.#call('RenderingControl', action, fields, affected, volume);
  };

  // What it is.

  async transport(): Promise<Transport> {
    const state = textOf(await this.#transport('GetTransportInfo'), 'CurrentTransportState');
    if (state === 'PLAYING') return 'playing';
    if (state === 'TRANSITIONING') return 'changing';
    if (state === 'STOPPED' || state === 'PAUSED_PLAYBACK' || state === 'NO_MEDIA_PRESENT') return 'paused';
    throw new ConnectionError('bad_answer');
  }
  async leader(): Promise<string | null> {
    return leaderIn(await this.#transport('GetMediaInfo'), this.ref);
  }
  async source(): Promise<Source> {
    const read = await this.#transport('GetMediaInfo');
    const uri = textOf(read, 'CurrentURI') ?? '';
    const lead = uri.startsWith(FOLLOWS) ? uri.slice(FOLLOWS.length) : undefined;
    if (isRef(lead) && lead !== this.ref) return { uri, follows: lead };
    const station = titleIn(textOf(read, 'CurrentURIMetaData'));
    return { uri, ...(station === undefined ? {} : { station }) };
  }
  async track(): Promise<Track> {
    const read = await this.#transport('GetPositionInfo');
    const [uri = '', n = ''] = [textOf(read, 'TrackURI'), textOf(read, 'Track')];
    const position = /^\d+$/.test(n) && !uri.trim().startsWith(FOLLOWS) ? Number(n) : 0;
    const about = metaIn(textOf(read, 'TrackMetaData'));
    const [title, by] = [about && textOf(about, 'title'), about && textOf(about, 'creator')];
    const live = about && textOf(about, 'streamContent');
    return {
      position: Number.isSafeInteger(position) && position > 0 ? position : null,
      ...(live !== undefined && live.trim() !== ''
        ? { title: live }
        : title === undefined || title === '' || isAddress(title)
          ? {}
          : { title }),
      ...(by === undefined || by === '' ? {} : { by }),
    };
  }
  async volume(): Promise<number> {
    return volumeIn(await this.#sound('GetVolume'));
  }
  async isMuted(): Promise<boolean> {
    const readings = allOf(await this.#sound('GetMute'), 'CurrentMute');
    const mute = readings[0]?.text.trim();
    if (readings.length !== 1 || (mute !== '0' && mute !== '1')) throw new ConnectionError('bad_answer');
    return mute === '1';
  }
  /** Every speaker of its household that is seen in the app of the maker, by the groups in which they play. */
  async groups(): Promise<Group[]> {
    return groupsIn(await this.#call('ZoneGroupTopology', 'GetZoneGroupState', {}));
  }
  /** Its favourites that can be started, in the order in which the owner has put them. */
  async saved(): Promise<Saved[]> {
    const read = await this.#call('ContentDirectory', 'Browse', {
      ...{ ObjectID: 'FV:2', BrowseFlag: 'BrowseDirectChildren', Filter: '*' },
      ...{ StartingIndex: '0', RequestedCount: '100', SortCriteria: '' },
    });
    const list = metaIn(textOf(read, 'Result'));
    if (list === undefined) return [];
    return allOf(list, 'item').flatMap((x) => {
      const [uri = '', title = '', meta = ''] = [textOf(x, 'res'), textOf(x, 'title'), textOf(x, 'resMD')];
      return isRadio(uri) || QUEUED.test(uri) ? [{ uri, title, meta }] : [];
    });
  }

  // What it does.

  play = (groups: readonly Membership[]) => this.#transport('Play', { Speed: '1' }, groups);
  pause = (groups: readonly Membership[]) => this.#transport('Pause', {}, groups);
  next = (groups: readonly Membership[]) => this.#transport('Next', {}, groups);
  setVolume = (n: number, groups: readonly Membership[] | 'own' = 'own') =>
    this.#sound('SetVolume', { DesiredVolume: String(n) }, groups, n);
  unmute = (volume: number) => this.#sound('SetMute', { DesiredMute: '0' }, 'own', volume);
  take = (groups: readonly Membership[], uri: string, meta = '') =>
    this.#transport('SetAVTransportURI', { CurrentURI: uri, CurrentURIMetaData: meta }, groups);
  /** Behind what plays now, so that nothing which stands there is lost. Gives the place where it begins. */
  async add(groups: readonly Membership[], { uri, meta }: Saved): Promise<number> {
    const read = await this.#transport(
      'AddURIToQueue',
      {
        ...{ EnqueuedURI: uri, EnqueuedURIMetaData: meta },
        ...{ DesiredFirstTrackNumberEnqueued: '0', EnqueueAsNext: '1' },
      },
      groups,
    );
    const n = textOf(read, 'FirstTrackNumberEnqueued') ?? '';
    if (!/^[1-9]\d{0,5}$/.test(n)) throw new ConnectionError('bad_answer');
    return Number(n);
  }
  goTo = (groups: readonly Membership[], track: number) =>
    this.#transport('Seek', { Unit: 'TRACK_NR', Target: String(track) }, groups);
  follow = (groups: readonly Membership[], lead: string) => this.take(groups, `${FOLLOWS}${lead}`);
  standAlone = ([lead = this.ref, ...refs]: readonly string[]) =>
    this.#transport('BecomeCoordinatorOfStandaloneGroup', {}, [{ lead, refs }]);
}

/** Of a stream without a name the speaker gives its address, or a part of it. */
const isAddress = (title: string): boolean => /^\S*[/?=]\S*$/.test(title);
/** A description inside of an answer. One that is none says nothing, and what else was answered counts. */
function metaIn(text: string | undefined): Node | undefined {
  if (text === undefined || !text.trimStart().startsWith('<')) return undefined;
  try {
    return readXml(text);
  } catch {
    return undefined;
  }
}
function titleIn(text: string | undefined): string | undefined {
  const at = metaIn(text);
  const title = at === undefined ? undefined : textOf(at, 'title');
  return title === undefined || title === '' || isAddress(title) ? undefined : title;
}
