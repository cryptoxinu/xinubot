import type { Json, JsonObject } from '@xinu/proto';
import type { Done, Thing } from '../describe/run.ts';
import { isWell, trouble } from '../describe/run.ts';
import type { Ability, Kind, Value } from '../model.ts';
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
  onOff,
  refused,
  share,
  statesOf,
  tenths,
  textOf,
  told,
} from './coded.ts';

// The cloud of SmartThings (developer.smartthings.com/docs/api/public, read 2026-12-28) with a personal access token. Such a
// token ends a day after it was made. A sign-in that lasts needs a program of one's own there, with a paid plan and a public
// address that it calls back, and there is neither.

/** One page of devices, with all that is known of each. */
const PAGE = 40;
const MOST_PAGES = 12;
const REF = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** With one of these it closes a way, watches a home, or lets water run. The cloud's word is not that of the thing. */
const GUARDED = [
  ...['lock', 'doorControl', 'garageDoorControl', 'valve', 'alarm', 'securitySystem', 'videoCamera'],
  ...['videoStream', 'lockCodes', 'ovenOperatingState', 'contactSensor', 'smokeDetector', 'waterSensor'],
];
const KINDS: Readonly<Record<string, Kind>> = {
  ...{ Light: 'light', LightBulb: 'light', SmartPlug: 'plug', Fan: 'fan', Blind: 'blind', Shade: 'blind' },
  Thermostat: 'thermostat',
};

type States = Readonly<Record<string, JsonObject>>;
/** What the main part of a device can do, with the last word on each. */
const statesIn = (device: JsonObject): States =>
  Object.fromEntries(
    listOf(listOf(device['components']).find((c) => c['id'] === 'main')?.['capabilities']).map((c) => [
      textOf(c['id']),
      objectOf(c['status']),
    ]),
  );
const said = (s: States, capability: string, attribute: string): JsonObject =>
  objectOf(objectOf(s[capability])[attribute]);
const valueIn = (s: States, capability: string, attribute: string): Json | undefined =>
  said(s, capability, attribute)['value'];

function kindOf(device: JsonObject, s: States): { kind: Kind; unsaid?: true } | null {
  if (GUARDED.some((c) => Object.hasOwn(s, c))) return null;
  const main = listOf(device['components']).find((c) => c['id'] === 'main');
  const named = listOf(main?.['categories']).flatMap((c) => KINDS[textOf(c['name'])] ?? []);
  const has = (c: string): boolean => Object.hasOwn(s, c);
  const kind = named[0];
  if (kind === 'thermostat' || (kind === undefined && has('thermostatHeatingSetpoint')))
    return has('thermostatHeatingSetpoint') ? { kind: 'thermostat' } : null;
  if (kind === 'blind' || (kind === undefined && has('windowShade')))
    return has('windowShade') ? { kind: 'blind' } : null;
  if (kind !== undefined) return has('switch') ? { kind } : null;
  if (has('colorControl') || has('colorTemperature')) return { kind: 'light' };
  // A switch in the wall, a television, a washing machine: the cloud does not say what goes on with it.
  if (has('switch')) return { kind: 'switch', unsaid: true };
  return Object.keys(sensorIn(s)).length > 0 ? { kind: 'sensor' } : null;
}
function abilitiesOf(kind: Kind, s: States): Ability[] {
  const has = (c: string): boolean => Object.hasOwn(s, c);
  if (kind === 'blind') return ['cover'];
  if (kind === 'thermostat')
    return ['target', ...(has('temperatureMeasurement') ? (['sensor'] as const) : [])];
  if (kind === 'sensor') return ['sensor'];
  const isLight = kind === 'light';
  return [
    'power',
    ...(isLight && has('switchLevel') ? (['level'] as const) : []),
    ...(isLight && has('colorControl') ? (['colour'] as const) : []),
    ...(isLight && has('colorTemperature') ? (['white'] as const) : []),
    ...(has('powerMeter') ? (['energy'] as const) : []),
  ];
}
const isF = (v: JsonObject): boolean => textOf(v['unit']) === 'F';
const degreesIn = (v: JsonObject): number | undefined => tenths(numberOf(v['value']), isF(v));
function sensorIn(s: States): JsonObject {
  const temperature = degreesIn(said(s, 'temperatureMeasurement', 'temperature'));
  const [humidity, light] = [
    numberOf(valueIn(s, 'relativeHumidityMeasurement', 'humidity')),
    numberOf(valueIn(s, 'illuminanceMeasurement', 'illuminance')),
  ];
  return {
    ...(temperature === undefined ? {} : { temperature }),
    ...(humidity === undefined ? {} : { humidity: Math.round(humidity) }),
    ...(light === undefined ? {} : { light: Math.round(light) }),
  };
}
function readingsOf(s: States): Partial<Record<Ability, Value | undefined>> {
  const [power, watts] = [valueIn(s, 'switch', 'switch'), numberOf(valueIn(s, 'powerMeter', 'power'))];
  const sensor = sensorIn(s);
  return {
    power: onOff(power === 'on' ? true : power === 'off' ? false : undefined),
    level: share(numberOf(valueIn(s, 'switchLevel', 'level'))),
    ...lookOf(s),
    cover: coverOf(s),
    target: degreesIn(said(s, 'thermostatHeatingSetpoint', 'heatingSetpoint')),
    ...(Object.keys(sensor).length === 0 ? {} : { sensor }),
    ...(watts === undefined ? {} : { energy: { watts: Math.round(watts) } }),
  };
}
/** It keeps a colour and a white side by side, and the lamp is in the one that was set last. */
function lookOf(s: States): Partial<Record<Ability, Value | undefined>> {
  const [hue, strong] = ['hue', 'saturation'].map((a) => said(s, 'colorControl', a)) as [
    JsonObject,
    JsonObject,
  ];
  const white = said(s, 'colorTemperature', 'colorTemperature');
  const [h, sat, kelvin] = [hue, strong, white].map((v) => numberOf(v['value']));
  const when = (v: JsonObject): number => Date.parse(textOf(v['timestamp'])) || 0;
  const isColour = h !== undefined && sat !== undefined && Math.max(when(hue), when(strong)) > when(white);
  if (isColour || (kelvin === undefined && h !== undefined && sat !== undefined))
    return { colour: { hue: Math.round(h * 3.6) % 360, saturation: Math.round(sat) } };
  return kelvin === undefined ? {} : { white: Math.round(kelvin) };
}
function coverOf(s: States): Value | undefined {
  const state = textOf(valueIn(s, 'windowShade', 'windowShade'));
  if (state === '') return undefined;
  const at = numberOf(valueIn(s, 'windowShadeLevel', 'shadeLevel'));
  const position = at ?? (state === 'open' ? 100 : state === 'closed' ? 0 : undefined);
  if (position === undefined) return null;
  return { position: Math.round(position), moving: state === 'opening' || state === 'closing' };
}

function commandOf({ ability, value }: Wish, isFahrenheit: boolean): JsonObject | null {
  const does = (capability: string, command: string, ...with_: Json[]): JsonObject => ({
    ...{ component: 'main', capability, command, arguments: with_ },
  });
  switch (ability) {
    case 'power':
      return does('switch', value === 'on' ? 'on' : 'off');
    case 'level':
      return value === 0 ? does('switch', 'off') : does('switchLevel', 'setLevel', value);
    case 'white':
      return does('colorTemperature', 'setColorTemperature', value);
    case 'colour':
      return isObject(value)
        ? does('colorControl', 'setColor', {
            hue: Math.round(Number(value['hue']) / 3.6),
            saturation: value['saturation'] ?? 0,
          })
        : null;
    case 'cover':
      if (value === 'stop') return does('windowShade', 'pause');
      if (value === 0 || value === 100) return does('windowShade', value === 0 ? 'close' : 'open');
      return does('windowShadeLevel', 'setShadeLevel', value);
    case 'target':
      return does('thermostatHeatingSetpoint', 'setHeatingSetpoint', degrees(Number(value), isFahrenheit));
    case 'mode':
    case 'lock':
    case 'media':
    case 'vacuum':
    case 'sensor':
    case 'energy':
    case 'camera':
      return null;
  }
}

async function devicesOf(ask: AskMaker): Promise<JsonObject[]> {
  const all: JsonObject[] = [];
  for (let page = 0; page < MOST_PAGES; page++) {
    const path = `/v1/devices?includeStatus=true&includeHealth=true&max=${PAGE}&page=${page}`;
    const body = objectOf(told(await ask({ method: 'GET', path }, 'question')));
    all.push(...listOf(body['items']));
    if (textOf(objectOf(objectOf(body['_links'])['next'])['href']) === '') break;
  }
  return all;
}
/** The names of the rooms are a nicety: without the right to read them the things come without. */
async function roomsOf(ask: AskMaker, devices: readonly JsonObject[]): Promise<Map<string, string>> {
  const places = [...new Set(devices.map((d) => textOf(d['locationId'])))].filter((id) => REF.test(id));
  const rooms = new Map<string, string>();
  for (const id of places.slice(0, 4)) {
    const answer = await after(ask({ method: 'GET', path: `/v1/locations/${id}/rooms` }, 'question'));
    if (answer === null || !isWell(answer.status)) continue;
    for (const r of listOf(objectOf(answer.body)['items'])) rooms.set(textOf(r['roomId']), textOf(r['name']));
  }
  return rooms;
}

export const SMARTTHINGS: Coded = {
  d: about({
    ...{ slug: 'smartthings', name: 'SmartThings', origin: 'https://api.smartthings.com', kind: 'light' },
    key: {
      ...{ label: 'Personal access token', page: 'https://account.smartthings.com/tokens' },
      removeBy: 'open account.smartthings.com/tokens and delete the token there.',
      ...{ header: 'Authorization', value: 'Bearer {key}' },
    },
    can: {
      reads: ['your SmartThings lights, plugs, blinds, thermostats and climate sensors'],
      asks: ['Switch and set them. Locks, doors and alarms stay in SmartThings'],
    },
  }),
  note: 'SmartThings ends such a token after one day, and then asks you for a new one. What speaks Matter is better added in Rooms, where it stays. Each change goes through SmartThings, also when you are at home.',
  async list(ask) {
    const devices = await devicesOf(ask);
    const rooms = await roomsOf(ask, devices);
    return devices.flatMap((d): Thing[] => {
      const ref = textOf(d['deviceId']);
      const states = statesIn(d);
      const is = REF.test(ref) ? kindOf(d, states) : null;
      if (is === null) return [];
      const can = abilitiesOf(is.kind, states);
      const answers = textOf(objectOf(d['healthState'])['state']) !== 'OFFLINE';
      const room = rooms.get(textOf(d['roomId'])) ?? '';
      return [
        {
          ...{ ref, ...is, abilities: can, answers },
          name: textOf(d['label']) || textOf(d['name']) || 'SmartThings device',
          ...(room === '' ? {} : { room }),
          states: answers ? statesOf(readingsOf(states)).filter((s) => can.includes(s.ability)) : [],
        },
      ];
    });
  },
  async act(ask, w): Promise<Done> {
    if (!REF.test(w.ref)) return refused;
    // It would switch the lamp on.
    if (w.quiet && w.ability !== 'power') return refused;
    const place = `/v1/devices/${w.ref}`;
    const unit = async (): Promise<boolean> => {
      const status = await ask({ method: 'GET', path: `${place}/components/main/status` }, 'question').then(
        told,
      );
      return isF(objectOf(objectOf(objectOf(status)['thermostatHeatingSetpoint'])['heatingSetpoint']));
    };
    const command = commandOf(w, w.ability === 'target' && (await unit()));
    if (command === null) return refused;
    const { status, body } = await ask(
      { method: 'POST', path: `${place}/commands`, json: { commands: [command] } },
      'act',
    );
    const met = trouble(status);
    if (met !== null) throw met;
    const [result] = listOf(objectOf(body)['results']);
    // It takes a command and hands it on. What became of it the next look says.
    return isWell(status) && textOf(result?.['status']) !== 'FAILED' ? { result: 'sent', also: [] } : refused;
  },
};
