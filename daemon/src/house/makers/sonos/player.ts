import type { Json } from '@xinu/proto';
import { ConnectionError } from '../../../connections/oauth.ts';
import type { NearAsk, NearQuestion } from '../../accounts.ts';
import { type Node, allOf, escaped, readXml, textOf } from './xml.ts';

// The control interface that each speaker of Sonos has on the network at home: SOAP over plain HTTP, as the speaker
// describes it itself under /xml/. The maker does not promise it to anybody.

/** Asks the speaker with this id. It is found anew by its announcement; no address of an answer is ever used. */
export type AskPlayer = (
  ref: string,
  q: NearQuestion,
  what: NearAsk,
  affected?: readonly string[],
) => Promise<{ status: number; body: Json }>;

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

export interface Source {
  uri: string;
  /** Undefined: it plays its own. Else the id of the one that it follows. */
  follows?: string;
  /** As the station calls itself. */
  station?: string;
}
export type Transport = 'playing' | 'paused' | 'changing';
export interface Track {
  /** Another one after "next". */
  mark: string;
  title?: string;
  by?: string;
}
export interface Station {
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
    affected?: readonly string[],
  ): Promise<Node> {
    const what = affected === undefined ? 'question' : 'act';
    const type = `urn:schemas-upnp-org:service:${service}:1`;
    const inside = Object.entries(args).map(([k, v]) => `<${k}>${escaped(v)}</${k}>`);
    const body =
      '<?xml version="1.0" encoding="utf-8"?>' +
      '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
      `<s:Body><u:${action} xmlns:u="${type}">${inside.join('')}</u:${action}></s:Body></s:Envelope>`;
    const said = await this.#ask(
      this.ref,
      {
        ...{ url: `http://home.invalid${SERVICES[service]}`, method: 'POST' },
        soap: { action: `"${type}#${action}"`, body, ...(what === 'act' ? { ms: ACT_MS } : {}) },
      },
      what,
      affected,
    );
    if (typeof said.body !== 'string') throw new ConnectionError('bad_answer');
    const read = readXml(said.body);
    if (said.status === 500) throw new PlayerSaidNo(Number(textOf(read, 'errorCode') ?? 0));
    const [answer] = allOf(read, `${action}Response`);
    // The owner can switch this interface off in the app of the maker. Then nothing here has a word for it.
    if (said.status !== 200 || answer === undefined) throw new ConnectionError('bad_answer');
    return answer;
  }
  #transport = (action: string, args: Record<string, string> = {}, affected?: readonly string[]) =>
    this.#call('AVTransport', action, { InstanceID: '0', ...args }, affected);
  #sound = (action: string, args: Record<string, string> = {}, affected?: readonly string[]) =>
    this.#call('RenderingControl', action, { InstanceID: '0', Channel: 'Master', ...args }, affected);

  // What it is.

  async transport(): Promise<Transport> {
    const state = textOf(await this.#transport('GetTransportInfo'), 'CurrentTransportState');
    if (state === 'PLAYING') return 'playing';
    if (state === 'TRANSITIONING') return 'changing';
    if (state === 'STOPPED' || state === 'PAUSED_PLAYBACK' || state === 'NO_MEDIA_PRESENT') return 'paused';
    throw new ConnectionError('bad_answer');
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
    const about = metaIn(textOf(read, 'TrackMetaData'));
    const [title, by] = [about && textOf(about, 'title'), about && textOf(about, 'creator')];
    const live = about && textOf(about, 'streamContent');
    return {
      mark: `${n} ${uri}`,
      ...(live !== undefined && live.trim() !== ''
        ? { title: live }
        : title === undefined || title === '' || isAddress(title)
          ? {}
          : { title }),
      ...(by === undefined || by === '' ? {} : { by }),
    };
  }
  async volume(): Promise<number> {
    const raw = textOf(await this.#sound('GetVolume'), 'CurrentVolume')?.trim() ?? '';
    if (!/^[0-9]+$/u.test(raw) || Number(raw) > 100) throw new ConnectionError('bad_answer');
    return Number(raw);
  }
  async isMuted(): Promise<boolean> {
    return textOf(await this.#sound('GetMute'), 'CurrentMute') === '1';
  }
  /** Every speaker of its household that is seen in the app of the maker, by the groups in which they play. */
  async groups(): Promise<Group[]> {
    const told = textOf(await this.#call('ZoneGroupTopology', 'GetZoneGroupState', {}), 'ZoneGroupState');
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
  /** The stations among its favourites, in the order in which the owner has put them. */
  async stations(): Promise<Station[]> {
    const read = await this.#call('ContentDirectory', 'Browse', {
      ...{ ObjectID: 'FV:2', BrowseFlag: 'BrowseDirectChildren', Filter: '*' },
      ...{ StartingIndex: '0', RequestedCount: '100', SortCriteria: '' },
    });
    const list = metaIn(textOf(read, 'Result'));
    if (list === undefined) return [];
    return allOf(list, 'item').flatMap((x) => {
      const [uri = '', title = '', meta = ''] = [textOf(x, 'res'), textOf(x, 'title'), textOf(x, 'resMD')];
      return isRadio(uri) ? [{ uri, title, meta }] : [];
    });
  }

  // What it does.

  play = (refs: readonly string[]) => this.#transport('Play', { Speed: '1' }, refs);
  pause = (refs: readonly string[]) => this.#transport('Pause', {}, refs);
  next = (refs: readonly string[]) => this.#transport('Next', {}, refs);
  setVolume = (n: number, refs: readonly string[] = [this.ref]) =>
    this.#sound('SetVolume', { DesiredVolume: String(n) }, refs);
  unmute = () => this.#sound('SetMute', { DesiredMute: '0' }, [this.ref]);
  take = (refs: readonly string[], uri: string, meta = '') =>
    this.#transport('SetAVTransportURI', { CurrentURI: uri, CurrentURIMetaData: meta }, refs);
  follow = (refs: readonly string[], lead: string) => this.take(refs, `${FOLLOWS}${lead}`);
  standAlone = (refs: readonly string[]) => this.#transport('BecomeCoordinatorOfStandaloneGroup', {}, refs);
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
