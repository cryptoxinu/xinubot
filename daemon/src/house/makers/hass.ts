import type { Json, JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { Description } from '../describe/check.ts';
import type { Done, Thing } from '../describe/run.ts';
import { isWell, trouble } from '../describe/run.ts';
import { type Ability, type Kind, type Value, isWhatWasAsked } from '../model.ts';
import {
  type AskMaker,
  type Coded,
  type Wish,
  about,
  after,
  degrees,
  isObject,
  listOf,
  numberOf,
  objectOf,
  refused,
  share,
  silent,
  statesOf,
  tenths,
  textOf,
  told,
} from './coded.ts';

// Home Assistant, by its REST interface (developers.home-assistant.io/docs/api/rest, read 2026-12-28), with a token that the
// owner made there. It passes on things of every maker. A lock, a door, a garage, an alarm and a contact are left out: what
// it keeps of one of these is its own word and not that of the thing (R-537, points 8 and 9). Of a camera, whatever its maker
// is and whether it speaks ONVIF or RTSP to it, it hands out one still at a time (R-726).

const DOMAINS = [
  ...(['light', 'switch', 'fan', 'cover', 'climate', 'media_player', 'vacuum', 'sensor'] as const),
  'camera',
] as const;
type Domain = (typeof DOMAINS)[number];
const CAMERA = /^camera\.[a-z0-9_]{1,200}$/;
/** As wide as a phone shows it, and small enough for one answer of a thing at home. It scales where it can. */
const STILL = 'width=640&height=360';
const ENTITY = new RegExp(`^(${DOMAINS.join('|')})\\.[a-z0-9_]{1,200}$`);
/** Of what covers something, these cover a window. The others close a way, or do not say what they are. */
const BLINDS = ['blind', 'curtain', 'shade', 'shutter', 'awning'];
const MEASURED: Readonly<Record<string, string>> = {
  ...{ temperature: 'temperature', humidity: 'humidity', illuminance: 'light' },
};
const NEEDED = [
  ...['friendly_name', 'device_class', 'unit_of_measurement', 'supported_color_modes', 'color_mode'],
  ...['brightness', 'hs_color', 'color_temp_kelvin', 'percentage', 'current_position', 'temperature'],
  ...['current_temperature', 'volume_level', 'is_volume_muted', 'media_title', 'media_artist'],
];
/**
 * Rendered by Home Assistant itself. The list of all states would name every sensor of the house with all that is known of
 * it, and no room; this has what is asked for, and the rooms.
 */
export const TEMPLATE = [
  '{% set ns = namespace(all=[]) %}',
  `{% for s in states if s.domain in ${JSON.stringify(DOMAINS)} %}`,
  `{% if s.domain != "sensor" or s.attributes.get("device_class") in ${JSON.stringify(Object.keys(MEASURED))} %}`,
  '{% set at = namespace(all={}) %}',
  `{% for k in ${JSON.stringify(NEEDED)} if s.attributes.get(k) is not none %}`,
  '{% set at.all = dict(at.all, **{k: s.attributes.get(k)}) %}{% endfor %}',
  '{% set ns.all = ns.all + [{"entity_id": s.entity_id, "state": s.state, "room": area_name(s.entity_id),',
  ' "attributes": at.all}] %}',
  '{% endif %}{% endfor %}{{ ns.all | to_json }}',
].join('');

const COLOURS = ['hs', 'xy', 'rgb', 'rgbw', 'rgbww'];
interface Entity {
  id: string;
  domain: Domain;
  state: string;
  at: JsonObject;
}
function entityOf(v: JsonObject): Entity | null {
  const id = textOf(v['entity_id']);
  const domain = ENTITY.exec(id)?.[1] as Domain | undefined;
  return domain === undefined
    ? null
    : { id, domain, state: textOf(v['state']), at: objectOf(v['attributes']) };
}
const classOf = ({ at }: Entity): string => textOf(at['device_class']);

function whatIs(e: Entity): { kind: Kind; abilities: Ability[]; unsaid?: true } | null {
  const modes = Array.isArray(e.at['supported_color_modes']) ? e.at['supported_color_modes'].map(String) : [];
  switch (e.domain) {
    case 'light':
      return {
        kind: 'light',
        abilities: [
          'power',
          ...(modes.some((m) => m !== 'onoff') ? (['level'] as const) : []),
          ...(modes.some((m) => COLOURS.includes(m)) ? (['colour'] as const) : []),
          ...(modes.includes('color_temp') ? (['white'] as const) : []),
        ],
      };
    case 'switch':
      return classOf(e) === 'outlet'
        ? { kind: 'plug', abilities: ['power'] }
        : { kind: 'switch', abilities: ['power'], unsaid: true };
    case 'fan':
      return { kind: 'fan', abilities: ['power', ...('percentage' in e.at ? (['level'] as const) : [])] };
    case 'cover':
      return BLINDS.includes(classOf(e)) ? { kind: 'blind', abilities: ['cover'] } : null;
    case 'climate':
      return { kind: 'thermostat', abilities: ['target', 'sensor'] };
    case 'media_player':
      return { kind: 'speaker', abilities: ['media'] };
    case 'vacuum':
      return { kind: 'vacuum', abilities: ['vacuum'] };
    case 'sensor':
      return Object.hasOwn(MEASURED, classOf(e)) ? { kind: 'sensor', abilities: ['sensor'] } : null;
    case 'camera':
      return { kind: 'camera', abilities: ['camera'] };
  }
}

const VACUUM: Readonly<Record<string, string>> = {
  ...{ docked: 'docked', cleaning: 'cleaning', paused: 'paused', idle: 'paused' },
  ...{ returning: 'returning', error: 'stuck' },
};
const hundred = (v: Json | undefined, of: number): number | undefined => {
  const n = numberOf(v);
  return n === undefined ? undefined : (n / of) * 100;
};
type Readings = Partial<Record<Ability, Value | undefined>>;
function readingsOf(e: Entity, isFahrenheit: boolean): Readings {
  const { at, state } = e;
  const power = state === 'on' || state === 'off' ? state : undefined;
  switch (e.domain) {
    case 'light': {
      const mode = textOf(at['color_mode']);
      const [hue, saturation] = Array.isArray(at['hs_color']) ? at['hs_color'].map(numberOf) : [];
      const isColour = COLOURS.includes(mode) && hue !== undefined && saturation !== undefined;
      return {
        ...{ power, level: share(hundred(at['brightness'], 255)) },
        ...(isColour ? { colour: { hue: Math.round(hue), saturation: Math.round(saturation) } } : {}),
        ...(mode === 'color_temp' ? { white: rounded(at['color_temp_kelvin']) } : {}),
      };
    }
    case 'switch':
      return { power };
    case 'fan':
      return { power, level: share(numberOf(at['percentage'])) };
    case 'cover': {
      const position =
        rounded(at['current_position']) ?? (state === 'open' ? 100 : state === 'closed' ? 0 : null);
      const isMoving = state === 'opening' || state === 'closing';
      return { cover: position === null ? null : { position, moving: isMoving } };
    }
    case 'climate': {
      const is = tenths(numberOf(at['current_temperature']), isFahrenheit);
      return {
        target: tenths(numberOf(at['temperature']), isFahrenheit),
        ...(is === undefined ? {} : { sensor: { temperature: is } }),
      };
    }
    case 'media_player':
      return { media: mediaOf(e) };
    case 'vacuum':
      return { vacuum: Object.hasOwn(VACUUM, state) ? VACUUM[state] : undefined };
    case 'sensor': {
      const n = Number.parseFloat(state);
      const name = MEASURED[classOf(e)];
      if (!Number.isFinite(n) || name === undefined) return {};
      const isF = textOf(at['unit_of_measurement']) === '°F';
      return { sensor: { [name]: name === 'temperature' ? (tenths(n, isF) ?? 0) : Math.round(n) } };
    }
    case 'camera':
      return { camera: 'present' };
  }
}
const rounded = (v: Json | undefined): number | undefined => {
  const n = numberOf(v);
  return n === undefined ? undefined : Math.round(n);
};
function mediaOf({ state, at }: Entity): Value {
  const volume = share(hundred(at['volume_level'], 1));
  const [title, by] = [textOf(at['media_title']), textOf(at['media_artist'])];
  return {
    play: state === 'playing' ? 'playing' : 'paused',
    ...(volume === undefined ? {} : { volume }),
    ...(title === '' ? {} : { title: title.slice(0, 80) }),
    ...(by === '' ? {} : { by: by.slice(0, 80) }),
    ...(at['is_volume_muted'] === true ? { muted: true } : {}),
  };
}

/** The action of Home Assistant that does it, and what goes with it. */
function actionOf(domain: Domain, w: Wish, isFahrenheit: boolean): [string, JsonObject] | null {
  const { ability, value, most } = w;
  if (ability === 'power') return [value === 'on' ? 'turn_on' : 'turn_off', {}];
  if (ability === 'level' && value === 0) return ['turn_off', {}];
  if (ability === 'level')
    return domain === 'fan' ? ['set_percentage', { percentage: value }] : lit({ brightness_pct: value });
  if (ability === 'white') return lit({ color_temp_kelvin: value });
  if (ability === 'colour' && isObject(value))
    return lit({ hs_color: [value['hue'] ?? 0, value['saturation'] ?? 0] });
  if (ability === 'cover') {
    const names = new Map<Value, string>([
      ['stop', 'stop_cover'],
      [0, 'close_cover'],
      [100, 'open_cover'],
    ]);
    const name = names.get(value);
    return name === undefined ? ['set_cover_position', { position: value }] : [name, {}];
  }
  if (ability === 'target') return ['set_temperature', { temperature: degrees(Number(value), isFahrenheit) }];
  if (ability === 'vacuum') {
    const names = new Map<Value, string>([
      ['cleaning', 'start'],
      ['paused', 'pause'],
      ['docked', 'return_to_base'],
    ]);
    const name = names.get(value);
    return name === undefined ? null : [name, {}];
  }
  if (ability !== 'media') return null;
  if (value === 'playing') return ['media_play', {}];
  if (value === 'paused') return ['media_pause', {}];
  const volume = isObject(value) ? numberOf(value['volume']) : undefined;
  return volume === undefined ? null : ['volume_set', { volume_level: Math.min(volume, most) / 100 }];
}
const lit = (what: JsonObject): [string, JsonObject] => ['turn_on', what];

const isFahrenheitIn = async (ask: AskMaker): Promise<boolean> =>
  textOf(
    objectOf(objectOf(told(await ask({ method: 'GET', path: '/api/config' }, 'question')))['unit_system'])[
      'temperature'
    ],
  ) === '°F';

const KEY: Description['key'] = {
  label: 'Long-lived access token of an administrator',
  removeBy: 'in Home Assistant, open your profile, then Security, and delete the token there.',
  ...{ header: 'Authorization', value: 'Bearer {key}' },
};
const CAN: Description['can'] = {
  reads: [
    'the lights, plugs, blinds, fans, thermostats, players, vacuums and climate sensors of your Home Assistant',
    'which cameras it has. The picture of each stays off until you switch it on',
  ],
  asks: ['Switch and set them. Locks, doors, garages and alarms stay in Home Assistant'],
};
const doings: Pick<Coded, 'list' | 'act' | 'still'> = {
  async list(ask) {
    const isFahrenheit = await isFahrenheitIn(ask);
    const all = told(
      await ask({ method: 'POST', path: '/api/template', json: { template: TEMPLATE } }, 'question'),
    );
    return listOf(all).flatMap((v): Thing[] => {
      const e = entityOf(v);
      const is = e === null ? null : whatIs(e);
      if (e === null || is === null) return [];
      const room = textOf(v['room']);
      const answers = e.state !== 'unavailable';
      return [
        {
          ...{ ref: e.id, name: textOf(e.at['friendly_name']) || e.id, answers, ...is },
          ...(room === '' ? {} : { room }),
          states:
            answers && e.state !== 'unknown'
              ? statesOf(readingsOf(e, isFahrenheit)).filter((s) => is.abilities.includes(s.ability))
              : [],
        },
      ];
    });
  },
  async act(ask, w): Promise<Done> {
    const domain = ENTITY.exec(w.ref)?.[1] as Domain | undefined;
    if (domain === undefined || domain === 'camera') return refused;
    // It cannot remember a brightness for a lamp that is off, and would switch it on.
    if (w.quiet && domain === 'light' && w.ability !== 'power') return refused;
    const isFahrenheit = w.ability === 'target' && (await isFahrenheitIn(ask));
    const does = actionOf(domain, w, isFahrenheit);
    if (does === null) return refused;
    const [name, more] = does;
    const path = `/api/services/${domain}/${name}`;
    const { status, body } = await ask({ method: 'POST', path, json: { entity_id: w.ref, ...more } }, 'act');
    // Its own way to the thing has failed. The account works.
    if (status >= 500) return silent;
    const met = trouble(status);
    if (met !== null) throw met;
    if (!isWell(status)) return refused;
    // It answers with whatever has changed meanwhile. A thing that takes longer is not among them, so it is looked at.
    const changed = listOf(body).find((v) => v['entity_id'] === w.ref);
    const now =
      changed ?? (await after(ask({ method: 'GET', path: `/api/states/${w.ref}` }, 'question').then(told)));
    const e = isObject(now ?? undefined) ? entityOf(objectOf(now ?? undefined)) : null;
    if (e === null) return { result: 'sent', also: [] };
    const readings = readingsOf(e, isFahrenheit);
    const isDark = w.ability === 'level' && w.value === 0;
    const [ability, value] = isDark ? (['power', 'off'] as const) : [w.ability, w.value];
    const is = readings[ability];
    return {
      result: is !== undefined && isWhatWasAsked(ability, value, is) ? 'confirmed' : 'sent',
      also: statesOf({ power: readings.power }).filter((s) => s.ability !== w.ability),
    };
  },
  async still(ask, ref) {
    if (!CAMERA.test(ref)) throw new XinuError('house_refused', 'this is no camera');
    const path = `/api/camera_proxy/${ref}?${STILL}`;
    const { status, bytes } = await ask({ method: 'GET', path, isPicture: true }, 'question');
    // It says 503 of a camera that is off and 500 of one without a picture. That is no fault of the account.
    const met = status >= 500 ? null : trouble(status);
    if (met !== null) throw met;
    if (!isWell(status) || bytes === undefined)
      throw new XinuError('house_no_answer', 'the camera gave no picture');
    return bytes;
  },
};

/** On the network at home, where it announces itself. */
export const HASS: Coded = {
  d: about({
    slug: 'hass',
    name: 'Home Assistant',
    origin: 'near:home_assistant',
    kind: 'light',
    key: KEY,
    can: CAN,
  }),
  sign: 'home_assistant',
  note: 'The server speaks with your Home Assistant directly, over your home network and unprotected. It works only while the server is at home.',
  ...doings,
};
/** The same one at an address on the internet, such as that of Nabu Casa. */
export const HASS_AWAY: Coded = {
  d: about({
    ...{ slug: 'hass_away', name: 'Home Assistant by its address', origin: 'https://home-assistant.invalid' },
    ...{ kind: 'light', key: KEY, can: CAN },
  }),
  byAddress: true,
  entries: [{ name: 'address', label: 'Its address, beginning with https://', secret: false }],
  note: 'For a Home Assistant that has an address on the internet, such as one of Nabu Casa. Each change goes there and back, also when you are at home.',
  ...doings,
};
