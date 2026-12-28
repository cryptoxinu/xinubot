import type { Json, JsonObject } from '@xinu/proto';
import type { Done, Thing } from '../describe/run.ts';
import { isWell, trouble } from '../describe/run.ts';
import { hueOf, mired, pointOf } from '../colour.ts';
import { type Ability, type Value, isWhatWasAsked } from '../model.ts';
import {
  type AskMaker,
  type Coded,
  type Wish,
  about,
  after,
  isObject,
  listOf,
  numberOf,
  objectOf,
  onOff,
  refused,
  share,
  statesOf,
  textOf,
  told,
} from './coded.ts';

// The bridge of Philips Hue: its CLIP API of the second version, over TLS on the network at home
// (developers.meethue.com, read 2026-12-28). A key is given to whoever asks within 30 seconds after somebody has pressed
// the button on the bridge.

const LIGHTS = '/clip/v2/resource/light';
/** As the bridge lists it among the programs that have a key. */
const WHO = 'xinu_bot#server';
const NOT_PRESSED = 101;
const REF = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const KEY = /^[A-Za-z0-9-]{10,128}$/;

const all = async (ask: AskMaker, what: string): Promise<JsonObject[]> =>
  listOf(objectOf(told(await ask({ method: 'GET', path: `/clip/v2/resource/${what}` }, 'question')))['data']);
const owner = (v: JsonObject): string => textOf(objectOf(v['owner'])['rid']);
const meta = (v: JsonObject): JsonObject => objectOf(v['metadata']);

function abilitiesOf(light: JsonObject, isPlug: boolean): Ability[] {
  const has = (name: string): boolean => isObject(light[name]);
  return [
    'power',
    ...(!isPlug && has('dimming') ? (['level'] as const) : []),
    ...(!isPlug && has('color') ? (['colour'] as const) : []),
    ...(!isPlug && has('color_temperature') ? (['white'] as const) : []),
  ];
}
function readingsOf(light: JsonObject): Partial<Record<Ability, Value | undefined>> {
  const white = objectOf(light['color_temperature']);
  const mirek = numberOf(white['mirek']);
  const { x, y } = objectOf(objectOf(light['color'])['xy']);
  const isWhite = white['mirek_valid'] === true && mirek !== undefined;
  const [px, py] = [numberOf(x), numberOf(y)];
  return {
    power: onOff(objectOf(light['on'])['on']),
    level: share(numberOf(objectOf(light['dimming'])['brightness'])),
    // A lamp is in one of the two, and the bridge says in which.
    ...(isWhite ? { white: mired(mirek) } : {}),
    ...(isWhite || px === undefined || py === undefined || py <= 0 ? {} : { colour: hueOf(px, py) }),
  };
}
const only = (states: Thing['states'], can: readonly Ability[]): Thing['states'] =>
  states.filter((s) => can.includes(s.ability));

function bodyOf({ ability, value, quiet }: Wish): JsonObject | null {
  const on = quiet ? {} : { on: { on: true } };
  if (ability === 'power') return { on: { on: value === 'on' } };
  if (ability === 'level')
    return value === 0 ? { on: { on: false } } : { ...on, dimming: { brightness: value as Json } };
  if (ability === 'white') {
    const mirek = Math.min(500, Math.max(153, mired(Number(value))));
    return { ...on, color_temperature: { mirek } };
  }
  if (ability !== 'colour' || !isObject(value)) return null;
  const { x, y } = pointOf(Number(value['hue']), Number(value['saturation']));
  return { ...on, color: { xy: { x: Number(x.toFixed(4)), y: Number(y.toFixed(4)) } } };
}

export const HUE: Coded = {
  d: about({
    ...{ slug: 'hue', name: 'Philips Hue', origin: 'near:hue', kind: 'light' },
    key: {
      label: 'Key of the bridge',
      removeBy: 'delete “xinu_bot” among the connected apps of the Hue app.',
      ...{ header: 'hue-application-key', value: '{key}' },
    },
    can: {
      reads: ['your Hue lamps and plugs, and the rooms they are in'],
      asks: ['Switch, dim and colour them'],
    },
  }),
  sign: 'hue',
  isSealed: true,
  note: 'The server speaks with the bridge directly, over your home network. It works only while the server is at home.',
  async pressed(ask) {
    const { status, body } = await ask(
      { method: 'POST', path: '/api', json: { devicetype: WHO, generateclientkey: true } },
      'act',
    );
    const [said] = isWell(status) ? listOf(body) : [];
    const key = textOf(objectOf(said?.['success'])['username']);
    if (KEY.test(key)) return key;
    if (objectOf(said?.['error'])['type'] === NOT_PRESSED) return null;
    // Something answers here that is no bridge, or that does not give keys.
    told({ status: isWell(status) ? 500 : status, body });
    return null;
  },
  async list(ask) {
    // One after the other: the bridge has little room for several at once.
    const lights = await all(ask, 'light');
    const devices = new Map((await all(ask, 'device')).map((d) => [textOf(d['id']), d]));
    const links = new Map(
      (await all(ask, 'zigbee_connectivity')).map((z) => [owner(z), textOf(z['status'])]),
    );
    const rooms = new Map(
      (await all(ask, 'room')).flatMap((r) =>
        listOf(r['children']).map((c) => [textOf(c['rid']), textOf(meta(r)['name'])] as const),
      ),
    );
    return lights.flatMap((light): Thing[] => {
      const [ref, of] = [textOf(light['id']), owner(light)];
      if (!REF.test(ref)) return [];
      const device = devices.get(of) ?? {};
      const isAlone = lights.filter((l) => owner(l) === of).length < 2;
      const names = [meta(device), meta(light)].map((m) => textOf(m['name']));
      const name = (isAlone ? names : names.reverse()).find((n) => n !== '') ?? 'Hue lamp';
      const isPlug = [meta(device), meta(light)].some((m) => m['archetype'] === 'plug');
      const model = textOf(objectOf(device['product_data'])['product_name']);
      const answers = [undefined, 'connected'].includes(links.get(of));
      const can = abilitiesOf(light, isPlug);
      const room = rooms.get(of) ?? '';
      return [
        {
          ...{ ref, name, answers, abilities: can, kind: isPlug ? 'plug' : 'light' },
          ...(model === '' ? {} : { model }),
          ...(room === '' ? {} : { room }),
          states: answers ? only(statesOf(readingsOf(light)), can) : [],
        },
      ];
    });
  },
  async act(ask, w): Promise<Done> {
    const json = REF.test(w.ref) ? bodyOf(w) : null;
    if (json === null) return refused;
    const path = `${LIGHTS}/${w.ref}`;
    const { status, body } = await ask({ method: 'PUT', path, json }, 'act');
    const met = trouble(status);
    if (met !== null) throw met;
    if (!isWell(status)) return refused;
    // It names the lamp when it has taken it, and says beside that what it could not do.
    if (listOf(objectOf(body)['data']).length === 0) return refused;
    const said = await after(ask({ method: 'GET', path }, 'question').then(told));
    const [light] = listOf(objectOf(said)['data']);
    if (light === undefined) return { result: 'sent', also: [] };
    const now = readingsOf(light);
    const isDark = w.ability === 'level' && w.value === 0;
    const [ability, value] = isDark ? (['power', 'off'] as const) : [w.ability, w.value];
    const is = now[ability];
    return {
      result: is !== undefined && isWhatWasAsked(ability, value, is) ? 'confirmed' : 'sent',
      also: statesOf({ power: now.power }).filter((s) => s.ability !== w.ability),
    };
  },
};
