import { type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Announced } from './announce.ts';

// Speakers of one household as the maker's own ones answer at home: SOAP over plain HTTP, each at a port of its own. What
// it knows of them is what their own descriptions under /xml/ say, and no real one was asked.

export interface FakeTrack {
  title: string;
  by?: string;
}
/** How a speaker behaves that does not simply do as it is told. */
export interface Manners {
  /** It takes the connection and never says a word. */
  isSilent?: boolean;
  /** So long it takes for each answer. */
  delayMs?: number;
  /** It says yes and does nothing. */
  lies?: boolean;
  /** It does the next act, and its answer is lost on the way. */
  losesNext?: boolean;
  /** The owner has switched its interface off in the app of the maker. */
  isShut?: boolean;
}
export interface FakeSpeaker extends Manners {
  readonly ref: string;
  name: string;
  /** The id of the one that it follows, or its own. */
  lead: string;
  uri: string;
  meta: string;
  play: 'PLAYING' | 'PAUSED_PLAYBACK' | 'STOPPED';
  /** So many looks from now on say that it is still changing. */
  changing: number;
  volume: number;
  muted: boolean;
  tracks: FakeTrack[];
  at: number;
  /** What it was asked, by the name of the action. Acts have what they ask behind it. */
  readonly asked: string[];
  /** What it announces while it is on. */
  sign: Announced | null;
}
export interface FakeStation {
  title: string;
  uri: string;
}
export interface Told {
  status: number;
  body: string;
}

const MARKS: Readonly<Record<string, string>> = {
  ...{ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' },
};
export const inXml = (text: string): string => text.replace(/[&<>"']/g, (c) => MARKS[c] ?? '');
const fromXml = (text: string): string =>
  Object.entries(MARKS).reduceRight((t, [c, mark]) => t.replaceAll(mark, c), text);
const queueOf = (ref: string): string => `x-rincon-queue:${ref}#0`;
const isRadio = (uri: string): boolean => /^x-(?:sonosapi-stream|rincon-mp3radio):/.test(uri);

const DIDL =
  '<DIDL-Lite xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/" xmlns:r="urn:schemas-rinconnetworks-com:metadata-1-0/" xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/">';
const about = (inside: string, attributes = ''): string =>
  `${DIDL}<item${attributes}>${inside}</item></DIDL-Lite>`;

/** What each of its acts asks for, as it stands in `asked`. */
const ACTS: Readonly<Record<string, string>> = {
  ...{ Play: '', Pause: '', Next: '', BecomeCoordinatorOfStandaloneGroup: '' },
  ...{ AddURIToQueue: 'EnqueuedURI', Seek: 'Target' },
  ...{ SetVolume: 'DesiredVolume', SetMute: 'DesiredMute', SetAVTransportURI: 'CurrentURI' },
};
class SaysNo extends Error {
  readonly code: number;
  constructor(code: number) {
    super(`no: ${code}`);
    this.code = code;
  }
}

export class FakeHousehold {
  readonly speakers: FakeSpeaker[] = [];
  /** What is in a playlist or an album among its favourites, by its address. */
  readonly lists = new Map<string, FakeTrack[]>();
  stations: FakeStation[] = [{ title: 'Radio One', uri: 'x-sonosapi-stream:s1?sid=254&flags=32' }];
  readonly #servers = new Map<string, Server>();
  /** The speakers whose number begins with this one's are of one household. */
  readonly #first: number;
  /** Whether the others go on playing along when the one that leads begins with something else. Nobody has asked a real one. */
  keepsGroup = false;

  constructor(first = 1) {
    this.#first = first;
  }

  speaker(name: string, o: Partial<FakeSpeaker> = {}): FakeSpeaker {
    const n = this.#first * 256 + this.speakers.length + 1;
    const ref = `RINCON_${n.toString(16).toUpperCase().padStart(12, '0')}01400`;
    const made: FakeSpeaker = {
      ...{ ref, name, lead: ref, uri: queueOf(ref), meta: '', play: 'STOPPED', changing: 0 },
      ...{ volume: 20, muted: false, at: 0, asked: [], sign: null },
      tracks: [
        { title: 'First song', by: 'A band' },
        { title: 'Second song', by: 'A band' },
      ],
      ...o,
    };
    this.speakers.push(made);
    return made;
  }
  of(ref: string): FakeSpeaker {
    const found = this.speakers.find((s) => s.ref === ref);
    if (found === undefined) throw new Error(`no such speaker: ${ref}`);
    return found;
  }
  /** Somebody puts it with another one, or by itself, in the app of the maker. */
  joins(s: FakeSpeaker, other: FakeSpeaker): void {
    this.#leaves(s);
    [s.lead, s.uri] = [other.lead, `x-rincon:${other.lead}`];
  }
  parts(s: FakeSpeaker): void {
    this.#leaves(s);
    Object.assign(s, { lead: s.ref, uri: queueOf(s.ref), meta: '', play: 'STOPPED' });
  }
  /** Those that followed it go on with what it played. */
  #leaves(s: FakeSpeaker): void {
    const [heir, ...rest] = this.speakers.filter((x) => x !== s && x.lead === s.ref);
    if (heir === undefined) return;
    const { play, meta, tracks, at } = s;
    const uri = isRadio(s.uri) ? s.uri : queueOf(heir.ref);
    Object.assign(heir, { lead: heir.ref, uri, meta, play, tracks, at });
    for (const x of rest) Object.assign(x, { lead: heir.ref, uri: `x-rincon:${heir.ref}` });
  }

  /** What one of them answers to a request. */
  answer(ref: string, action: string, body: string): Told {
    const s = this.of(ref);
    if (s.isShut === true) return { status: 403, body: '' };
    const arg = (name: string): string =>
      fromXml(new RegExp(`<${name}>([^<]*)</${name}>`).exec(body)?.[1] ?? '');
    const asks = ACTS[action];
    s.asked.push(asks === undefined || asks === '' ? action : `${action} ${arg(asks)}`);
    try {
      const out = asks === undefined ? this.#says(s, action, arg) : this.#does(s, action, arg);
      const inside = Object.entries(out).map(([k, v]) => `<${k}>${inXml(v)}</${k}>`);
      return {
        status: 200,
        body: envelope(`<u:${action}Response xmlns:u="urn:x">${inside.join('')}</u:${action}Response>`),
      };
    } catch (e) {
      if (!(e instanceof SaysNo)) throw e;
      const fault = `<s:Fault><faultcode>s:Client</faultcode><faultstring>UPnPError</faultstring><detail><UPnPError xmlns="urn:schemas-upnp-org:control-1-0"><errorCode>${e.code}</errorCode></UPnPError></detail></s:Fault>`;
      return { status: 500, body: envelope(fault) };
    }
  }

  #says(s: FakeSpeaker, action: string, arg: (name: string) => string): Record<string, string> {
    const lead = this.of(s.lead);
    switch (action) {
      case 'GetTransportInfo': {
        const isChanging = lead.changing > 0;
        if (isChanging) lead.changing -= 1;
        return { CurrentTransportState: isChanging ? 'TRANSITIONING' : lead.play, CurrentSpeed: '1' };
      }
      case 'GetMediaInfo':
        return { NrTracks: '1', CurrentURI: s.uri, CurrentURIMetaData: s.meta };
      case 'GetPositionInfo': {
        if (s !== lead) return { Track: '1', TrackURI: s.uri, TrackMetaData: '' };
        const now = s.tracks[s.at];
        if (now === undefined) return { Track: '0', TrackURI: '', TrackMetaData: '' };
        const isLive = isRadio(s.uri);
        const text = isLive
          ? `<dc:title>s1?sid=254</dc:title><r:streamContent>${inXml(now.title)}</r:streamContent>`
          : `<dc:title>${inXml(now.title)}</dc:title><dc:creator>${inXml(now.by ?? '')}</dc:creator><upnp:albumArtURI>http://192.0.2.7/cover.jpg</upnp:albumArtURI>`;
        return {
          ...{ Track: isLive ? '1' : String(s.at + 1), TrackMetaData: about(text) },
          TrackURI: isLive ? s.uri : `x-file-cifs://shelf/${s.at + 1}.mp3`,
        };
      }
      case 'GetVolume':
        return { CurrentVolume: String(s.volume) };
      case 'GetMute':
        return { CurrentMute: s.muted ? '1' : '0' };
      case 'GetZoneGroupState':
        return { ZoneGroupState: this.#groups() };
      case 'Browse': {
        if (arg('ObjectID') !== 'FV:2') throw new SaysNo(701);
        const list = this.stations.map(
          ({ title, uri }) =>
            `<item><dc:title>${inXml(title)}</dc:title><res>${inXml(uri)}</res><r:resMD>${inXml(about(`<dc:title>${inXml(title)}</dc:title>`))}</r:resMD></item>`,
        );
        return { Result: `${DIDL}${list.join('')}</DIDL-Lite>`, NumberReturned: String(list.length) };
      }
      default:
        throw new SaysNo(401);
    }
  }
  /** Everything of it is escaped once more on its way out. */
  #groups(): string {
    const groups = this.speakers.flatMap((lead) => {
      const members = this.speakers.filter((s) => s.lead === lead.ref);
      if (members.length === 0) return [];
      const each = members.map(
        (s) =>
          `<ZoneGroupMember UUID="${s.ref}" ZoneName="${inXml(s.name)}" Location="http://192.0.2.9:1400/xml/device_description.xml"/>`,
      );
      return [`<ZoneGroup Coordinator="${lead.ref}" ID="${lead.ref}:1">${each.join('')}</ZoneGroup>`];
    });
    return `<ZoneGroupState><ZoneGroups>${groups.join('')}</ZoneGroups><VanishedDevices/></ZoneGroupState>`;
  }

  #does(s: FakeSpeaker, action: string, arg: (name: string) => string): Record<string, string> {
    if (s.lies === true) return {};
    if (action === 'SetVolume') s.volume = Number(arg('DesiredVolume'));
    else if (action === 'SetMute') s.muted = arg('DesiredMute') === '1';
    else if (action === 'BecomeCoordinatorOfStandaloneGroup') this.parts(s);
    else if (action === 'SetAVTransportURI') {
      const uri = arg('CurrentURI');
      const lead = /^x-rincon:(.+)$/.exec(uri)?.[1];
      if (lead !== undefined) this.joins(s, this.of(lead));
      else {
        if (!this.keepsGroup || s.lead !== s.ref) this.#leaves(s);
        Object.assign(s, { lead: s.ref, uri, meta: arg('CurrentURIMetaData'), play: 'STOPPED', at: 0 });
      }
    } else {
      // Only the one that leads knows what plays.
      if (s.lead !== s.ref) throw new SaysNo(800);
      if (action === 'Play') {
        if (s.uri === '') throw new SaysNo(701);
        [s.play, s.changing] = ['PLAYING', s.play === 'PLAYING' ? 0 : 1];
      } else if (action === 'AddURIToQueue') {
        const added = this.lists.get(arg('EnqueuedURI'));
        if (added === undefined) throw new SaysNo(804);
        const at = s.tracks.length === 0 ? 0 : s.at + 1;
        s.tracks = [...s.tracks.slice(0, at), ...added, ...s.tracks.slice(at)];
        return { FirstTrackNumberEnqueued: String(at + 1), NumTracksAdded: String(added.length) };
      } else if (action === 'Seek') {
        const n = Number(arg('Target'));
        if (arg('Unit') !== 'TRACK_NR' || isRadio(s.uri) || s.tracks[n - 1] === undefined)
          throw new SaysNo(711);
        s.at = n - 1;
      } else if (action === 'Pause') {
        if (s.play !== 'PLAYING') throw new SaysNo(701);
        s.play = 'PAUSED_PLAYBACK';
      } else {
        // A station has no next one.
        if (isRadio(s.uri) || s.at + 1 >= s.tracks.length) throw new SaysNo(711);
        s.at += 1;
      }
    }
    return {};
  }

  /** It is switched on: it listens at a port that is free, and says so. */
  async on(s: FakeSpeaker): Promise<Announced> {
    const server = createServer((q, r) => {
      const read: Buffer[] = [];
      q.on('data', (part: Buffer) => read.push(part));
      q.on('end', () => {
        if (s.isSilent === true) return;
        const action = /#(\w+)"$/.exec(String(q.headers['soapaction']))?.[1] ?? '';
        const told = this.answer(s.ref, action, Buffer.concat(read).toString('utf8'));
        if (s.losesNext === true && ACTS[action] !== undefined) {
          s.losesNext = false;
          q.socket.destroy();
          return;
        }
        const say = (): void =>
          void r.writeHead(told.status, { 'content-type': 'text/xml; charset="utf-8"' }).end(told.body);
        if (s.delayMs === undefined) say();
        else setTimeout(say, s.delayMs);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    this.#servers.set(s.ref, server);
    const { port } = server.address() as AddressInfo;
    s.sign = {
      ...{ type: '_sonos._tcp', name: `${s.ref}@${s.name}`, host: `sonos-${s.ref.slice(7, 19)}`, port: 1443 },
      text: {
        info: `/api/v1/players/${s.ref}/info`,
        location: `http://127.0.0.1:${port}/xml/device_description.xml`,
      },
    };
    return s.sign;
  }
  /** The plug is pulled. */
  async off(s: FakeSpeaker): Promise<void> {
    const server = this.#servers.get(s.ref);
    this.#servers.delete(s.ref);
    if (server === undefined) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  close = async (): Promise<void> => void (await Promise.all(this.speakers.map((s) => this.off(s))));
}

const envelope = (inside: string): string =>
  `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>${inside}</s:Body></s:Envelope>`;
