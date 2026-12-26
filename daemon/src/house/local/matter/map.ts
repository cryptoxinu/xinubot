import type { Json, JsonObject } from '@xinu/proto';
import type { PairedPart } from '@xinu/proto/house';
import { type Ability, type Kind, type Limits, type Value, isTold, shownText } from '../../model.ts';

/** An endpoint as this file sees it: its device types and the state of its clusters, by matter.js's names. */
export interface View {
  readonly number: number;
  readonly types: readonly number[];
  state(cluster: string): Readonly<Record<string, unknown>> | undefined;
}

/** The kind by the device type of the Matter device library (rule 15). A type that is not here is `other`. */
const KINDS: Readonly<Record<number, Kind>> = {
  ...{ 0x0100: 'light', 0x0101: 'light', 0x010c: 'light', 0x010d: 'light' },
  ...{ 0x010a: 'plug', 0x010b: 'plug', 0x010f: 'plug', 0x0110: 'plug' },
  ...{ 0x000f: 'switch', 0x0103: 'switch', 0x0104: 'switch', 0x0105: 'switch' },
  ...{ 0x000a: 'lock', 0x0230: 'garage', 0x0202: 'blind' },
  ...{ 0x0301: 'thermostat', 0x0072: 'thermostat', 0x0309: 'heater', 0x050f: 'heater' },
  ...{ 0x002b: 'fan', 0x002d: 'fan', 0x007a: 'fan', 0x0022: 'speaker', 0x0074: 'vacuum' },
  ...{ 0x0015: 'sensor', 0x0106: 'sensor', 0x0107: 'sensor', 0x0302: 'sensor', 0x0307: 'sensor' },
  ...{ 0x0076: 'sensor', 0x0043: 'sensor', 0x0041: 'sensor', 0x0044: 'sensor', 0x002c: 'sensor' },
  // What sees or hears is a tile and tells what its sensors tell; no picture and no sound is asked for (SEC-443).
  ...{
    0x0042: 'valve',
    0x0140: 'camera',
    0x0142: 'camera',
    0x0143: 'camera',
    0x0144: 'camera',
    0x0145: 'camera',
  },
  ...{ 0x0141: 'switch', 0x0148: 'switch' },
  ...{ 0x0077: 'cooker', 0x0078: 'cooker', 0x0079: 'cooker', 0x007b: 'cooker' },
};
/** Endpoints that carry something for the others and are no thing by themselves. */
const CARRIERS: ReadonlySet<number> = new Set([
  ...[0x0016, 0x0011, 0x0012, 0x0014, 0x000e, 0x0013, 0x0510, 0x0090, 0x0091, 0x0019],
]);
export const BRIDGE = 0x000e;
export const BRIDGED = 0x0013;

const kindOf = (e: View): Kind | null => {
  const things = e.types.filter((t) => !CARRIERS.has(t));
  if (things.length === 0) return null;
  return things.map((t) => KINDS[t]).find((k) => k !== undefined) ?? 'other';
};

type Told = Partial<Record<Ability, Value>>;
type Cluster = Readonly<Record<string, unknown>>;

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const has = (c: Cluster, feature: string): boolean =>
  (c['featureMap'] as Record<string, boolean> | undefined)?.[feature] === true;
const percent = (raw: number): number => Math.min(100, Math.max(raw > 0 ? 1 : 0, Math.round(raw / 2.54)));

export const THERMOSTAT_MODES: Readonly<Record<number, string>> = {
  ...{ 0: 'off', 1: 'auto', 3: 'cool', 4: 'heat', 7: 'fan only', 8: 'dry' },
};
const RVC: Readonly<Record<number, string>> = {
  ...{
    0: 'docked',
    1: 'cleaning',
    2: 'paused',
    3: 'stuck',
    0x40: 'returning',
    0x41: 'docked',
    0x42: 'docked',
  },
};

/** The colour of a lamp that only knows a point on the plane of colours, and the point of a colour. */
export function hueOf(x: number, y: number): { hue: number; saturation: number } {
  const [X, Z] = [x / y, (1 - x - y) / y];
  const rgb = [
    3.2406 * X - 1.5372 - 0.4986 * Z,
    -0.9689 * X + 1.8758 + 0.0415 * Z,
    0.0557 * X - 0.204 + 1.057 * Z,
  ].map((c) => Math.max(0, c));
  const most = Math.max(...rgb, 1e-6);
  const [r = 0, g = 0, b = 0] = rgb.map((c) => gamma(c / most));
  const span = Math.max(r, g, b) - Math.min(r, g, b);
  if (span < 1e-4) return { hue: 0, saturation: 0 };
  const top = Math.max(r, g, b);
  const sixth = top === r ? ((g - b) / span + 6) % 6 : top === g ? (b - r) / span + 2 : (r - g) / span + 4;
  return { hue: Math.round(sixth * 60) % 360, saturation: Math.round((span / top) * 100) };
}
export function pointOf(hue: number, saturation: number): { x: number; y: number } {
  const channel = (n: number): number => {
    const k = (n + hue / 60) % 6;
    return linear(1 - (saturation / 100) * Math.max(0, Math.min(k, 4 - k, 1)));
  };
  const [r, g, b] = [channel(5), channel(3), channel(1)];
  const X = 0.4124 * r + 0.3576 * g + 0.1805 * b;
  const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const sum = X + Y + 0.0193 * r + 0.1192 * g + 0.9505 * b;
  return { x: X / sum, y: Y / sum };
}
const gamma = (c: number): number => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
const linear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

function colourOf(c: Cluster): Value | null {
  if (has(c, 'hueSaturation')) {
    const [hue, saturation] = [num(c['currentHue']), num(c['currentSaturation'])];
    if (hue === null || saturation === null) return null;
    return { hue: Math.round((hue / 254) * 360) % 360, saturation: percent(saturation) };
  }
  const [x, y] = [num(c['currentX']), num(c['currentY'])];
  return x === null || y === null || y === 0 ? null : hueOf(x / 65_536, y / 65_536);
}

/** A null is a value that the device does not know now. None at all: it has no such value in the mode that it is in. */
type Reading = [Ability, Value | undefined];
/** What each cluster tells, as our abilities. */
const READERS: Readonly<Record<string, (c: Cluster, e: View, kind: Kind) => Reading[]>> = {
  onOff: (c) => [['power', c['onOff'] === true ? 'on' : 'off']],
  levelControl(c) {
    const level = num(c['currentLevel']);
    return [['level', level === null ? null : percent(level)]];
  },
  colorControl(c) {
    const told: Reading[] = [];
    const mireds = num(c['colorTemperatureMireds']);
    const mode = num(c['colorMode']);
    if (has(c, 'hueSaturation') || has(c, 'xy')) told.push(['colour', mode === 2 ? undefined : colourOf(c)]);
    if (has(c, 'colorTemperature'))
      told.push([
        'white',
        mode !== 2 ? undefined : mireds === null || mireds === 0 ? null : Math.round(1e6 / mireds),
      ]);
    return told;
  },
  doorLock(c) {
    const state = num(c['lockState']);
    const words = { 0: 'jammed', 1: 'locked', 2: 'unlocked', 3: 'unlocked' } as Record<number, string>;
    return [['lock', state === null ? null : (words[state] ?? null)]];
  },
  thermostat(c) {
    const mode = num(c['systemMode']);
    const wanted = num(c[mode === 3 ? 'occupiedCoolingSetpoint' : 'occupiedHeatingSetpoint']);
    const inside = num(c['localTemperature']);
    return [
      ['target', wanted === null ? null : Math.round(wanted / 10)],
      ['mode', mode === null ? null : (THERMOSTAT_MODES[mode] ?? null)],
      ['sensor', inside === null ? null : { temperature: Math.round(inside / 10) }],
    ];
  },
  windowCovering(c) {
    const closed = num(c['currentPositionLiftPercent100ths']);
    const status = c['operationalStatus'] as { global?: number } | undefined;
    if (closed === null) return [['cover', null]];
    return [['cover', { position: 100 - Math.round(closed / 100), moving: (status?.global ?? 0) !== 0 }]];
  },
  closureControl(c) {
    const state = c['overallCurrentState'] as { position?: number | null } | null | undefined;
    const position = num(state?.position);
    const moving = num(c['mainState']) === 1;
    return [['cover', position === null ? null : { position: position === 0 ? 0 : 100, moving }]];
  },
  fanControl(c, e) {
    const now = num(c['percentCurrent']) ?? num(c['percentSetting']);
    const told: Reading[] = [['level', now]];
    if (e.state('onOff') === undefined) told.push(['power', now === null ? null : now > 0 ? 'on' : 'off']);
    return told;
  },
  rvcOperationalState: (c) => [['vacuum', RVC[num(c['operationalState']) ?? -1] ?? null]],
  valveConfigurationAndControl(c) {
    const state = num(c['currentState']);
    return [['power', state === null ? null : state === 0 ? 'off' : 'on']];
  },
  electricalPowerMeasurement(c) {
    const power = c['activePower'];
    const milliwatts = typeof power === 'bigint' ? Number(power) : num(power);
    return [['energy', milliwatts === null ? null : { watts: Math.round(milliwatts / 1000) }]];
  },
  occupancySensing(c) {
    const seen = c['occupancy'] as { occupied?: boolean } | undefined;
    return [['sensor', { motion: seen?.occupied === true }]];
  },
  booleanState(c, e) {
    const is = c['stateValue'] === true;
    // A contact that is closed says true; a sensor of water says true when it is wet.
    if (e.types.includes(0x0015)) return [['sensor', { contact: is }]];
    return e.types.some((t) => t === 0x0043 || t === 0x0044) ? [['sensor', { leak: is }]] : [];
  },
  temperatureMeasurement: (c) => reading('temperature', num(c['measuredValue']), (v) => v / 10),
  relativeHumidityMeasurement: (c) => reading('humidity', num(c['measuredValue']), (v) => v / 100),
  illuminanceMeasurement: (c) =>
    reading('light', num(c['measuredValue']), (v) => (v === 0 ? 0 : 10 ** ((v - 1) / 10_000))),
  smokeCoAlarm(c) {
    const loud = (name: string): boolean => (num(c[name]) ?? 0) > 0;
    const told: JsonObject = {};
    if (has(c, 'smokeAlarm')) told['smoke'] = loud('smokeState');
    if (has(c, 'coAlarm')) told['gas'] = loud('coState');
    return [['sensor', told]];
  },
  powerSource(c, _, kind) {
    const half = num(c['batPercentRemaining']);
    // Only where it says something about the thing itself: a door that will not lock tomorrow, a sensor going quiet.
    if (half === null || (kind !== 'sensor' && kind !== 'lock' && kind !== 'switch')) return [];
    return [['sensor', { battery: Math.round(half / 2) }]];
  },
};
const reading = (name: string, raw: number | null, to: (v: number) => number): Reading[] => [
  ['sensor', raw === null ? null : { [name]: Math.round(to(raw)) }],
];

const isObject = (v: Json | undefined): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** One thing that acts alone, on the endpoints that make it. The first is the one it is asked at. */
export interface Thing {
  kind: Kind;
  endpoints: View[];
}

/** What an endpoint answers with yes or no: that a door is closed, that it is wet, that somebody is there. */
const answersOf = (e: View): string[] =>
  valuesOf({ kind: 'sensor', endpoints: [e] }).flatMap(([ability, value]) =>
    ability === 'sensor' && isObject(value)
      ? Object.keys(value).filter((name) => typeof value[name] === 'boolean')
      : [],
  );

/**
 * The things of one device (rule 15). Endpoints that only measure are one thing: a sensor with several readings. One that
 * gives an answer which that sensor has already is a thing of its own: a closed door says nothing of the open one beside
 * it, and a dry floor nothing of the wet one (R-537).
 */
export function thingsOf(endpoints: readonly View[]): Thing[] {
  const things: Thing[] = [];
  const carried: View[] = [];
  let sensor: Thing | undefined;
  for (const e of endpoints) {
    const kind = kindOf(e);
    if (kind === null) carried.push(e);
    else if (kind === 'sensor' && sensor !== undefined && !isAnswered(sensor, e)) sensor.endpoints.push(e);
    else {
      const thing = { kind, endpoints: [e] };
      if (kind === 'sensor') sensor ??= thing;
      things.push(thing);
    }
  }
  // What a meter or a battery on an endpoint of its own says is said of the whole device: it goes to its first thing.
  things[0]?.endpoints.push(...carried);
  return things;
}

function isAnswered(sensor: Thing, e: View): boolean {
  const has = sensor.endpoints.flatMap(answersOf);
  return answersOf(e).some((name) => has.includes(name));
}

/** The abilities of a thing, also of those whose value it does not know now. */
export function abilitiesOf(t: Thing): Ability[] {
  const found = new Set<Ability>();
  for (const [ability] of valuesOf(t)) found.add(ability);
  // A button is no state, so nothing of it is there before it is pressed.
  if (t.endpoints.some((e) => e.state('switch') !== undefined)) found.add('sensor');
  // The volume of a speaker is its level, and nothing plays on one that only knows its volume.
  return [...found];
}

function valuesOf(t: Thing): Reading[] {
  return t.endpoints.flatMap((e) =>
    Object.entries(READERS).flatMap(([cluster, read]) => {
      const state = e.state(cluster);
      return state === undefined ? [] : read(state, e, t.kind);
    }),
  );
}

/**
 * What a thing tells now. What it does not know is told as a null, whatever thing it is, and so is a value in a form that
 * the model does not know: its last word would stand there as one of now (R-537, point 4).
 */
export function toldBy(t: Thing): Told {
  const told: Told = {};
  for (const [ability, value] of valuesOf(t)) {
    if (value === undefined) continue;
    const before = told[ability];
    const whole = isObject(value) && isObject(before) ? { ...before, ...value } : value;
    if (whole !== null && isTold(ability, whole)) told[ability] = whole;
    else told[ability] ??= null;
  }
  return told;
}

/** A press of a button, by the event that ends it: each device sends only those that it has. */
export function pressOf(e: View, event: string, payload: unknown): 'single' | 'double' | 'long' | null {
  const c = e.state('switch') ?? {};
  const count = (payload as { totalNumberOfPressesCounted?: number } | undefined)
    ?.totalNumberOfPressesCounted;
  if (event === 'LongPress') return 'long';
  if (event === 'MultiPressComplete') return count === 2 ? 'double' : 'single';
  if (has(c, 'momentarySwitchMultiPress')) return null;
  // One that counts nothing says that it was let go, and a plain doorbell only that it was pressed.
  return event === (has(c, 'momentarySwitchRelease') ? 'ShortRelease' : 'InitialPress') ? 'single' : null;
}

const LABELS = ['fixedLabel', 'userLabel'];
/** The room that a bridge says for a device: Matter has no field for it, but a label by that name. */
export function roomOf(endpoints: readonly View[]): string | undefined {
  for (const e of endpoints)
    for (const cluster of LABELS) {
      const list = e.state(cluster)?.['labelList'];
      if (!Array.isArray(list)) continue;
      const found = (list as { label?: unknown; value?: unknown }[]).find(
        (l) => typeof l.label === 'string' && l.label.toLowerCase() === 'room',
      );
      const name = typeof found?.value === 'string' ? shownText(found.value) : '';
      if (name !== '') return name;
    }
  return undefined;
}

export interface About {
  name: string;
  maker?: string;
  model?: string;
}
/** What a device says of itself. All of it is text from outside. */
export function aboutOf(c: Cluster | undefined): About {
  const text = (name: string): string => (typeof c?.[name] === 'string' ? shownText(c[name]) : '');
  const [label, model, maker] = [text('nodeLabel'), text('productName'), text('vendorName')];
  return {
    name: label === '' ? (model === '' ? 'Device' : model) : label,
    ...(maker === '' ? {} : { maker }),
    ...(model === '' ? {} : { model }),
  };
}

function limitsOf(t: Thing): Limits {
  // A door that moves is shown. It closes from here only once its driver knows that nothing stands in its way.
  if (t.kind !== 'blind' && abilitiesOf(t).includes('cover')) return { tellsOnly: ['cover'] };
  if (!t.endpoints.some((e) => e.state('thermostat') !== undefined)) return {};
  const c = t.endpoints.map((e) => e.state('thermostat')).find((s) => s !== undefined) ?? {};
  const modes = ['off'];
  if (has(c, 'heating')) modes.push('heat');
  if (has(c, 'cooling')) modes.push('cool');
  if (has(c, 'autoMode')) modes.push('auto');
  return { modes };
}

/** A thing as the house keeps it. `more`: the device has several, so each says which one it is. */
export function describePart(t: Thing, id: PairedPart['id'], about: About, nth: number | null): PairedPart {
  const limits = limitsOf(t);
  return {
    id,
    name: shownText(nth === null ? about.name : `${about.name} ${nth}`),
    kind: t.kind,
    abilities: abilitiesOf(t),
    tells: true,
    ...(Object.keys(limits).length === 0 ? {} : { limits }),
  };
}

/** What a device must be asked to have a part as wanted: a command of a cluster, or a value to write. */
export type Ask =
  | { endpoint: number; cluster: string; command: string; args?: Record<string, unknown> }
  | { endpoint: number; cluster: string; write: Record<string, unknown> };

const WHILE_OFF = { optionsMask: { executeIfOff: true }, optionsOverride: { executeIfOff: true } };
const SWEEP = { transitionTime: 0 };

/**
 * Null when the thing has no way to do it. What opens a lock, a door or a valve is not here at all. `isQuiet`: a lamp
 * that is off takes the value and stays off.
 */
export function askOf(t: Thing, ability: Ability, value: Value, isQuiet = false): Ask | null {
  const at = (cluster: string): { endpoint: number; cluster: string; state: Cluster } | null => {
    for (const e of t.endpoints) {
      const state = e.state(cluster);
      if (state !== undefined) return { endpoint: e.number, cluster, state };
    }
    return null;
  };
  const ask = (
    cluster: string,
    command: string,
    args?: Record<string, unknown> | ((state: Cluster) => Record<string, unknown> | null),
  ): Ask | null => {
    const found = at(cluster);
    if (found === null) return null;
    const given = typeof args === 'function' ? args(found.state) : args;
    if (given === null) return null;
    return { endpoint: found.endpoint, cluster, command, ...(given === undefined ? {} : { args: given }) };
  };
  const write = (cluster: string, values: Record<string, unknown>): Ask | null => {
    const found = at(cluster);
    return found === null ? null : { endpoint: found.endpoint, cluster, write: values };
  };

  switch (ability) {
    case 'power':
      if (t.kind === 'valve') return value === 'off' ? ask('valveConfigurationAndControl', 'close') : null;
      return (
        ask('onOff', value === 'on' ? 'on' : 'off') ??
        write('fanControl', { percentSetting: value === 'on' ? 100 : 0 })
      );
    case 'level': {
      const wanted = Number(value);
      if (at('levelControl') === null) return write('fanControl', { percentSetting: wanted });
      if (wanted === 0 && at('onOff') !== null) return ask('onOff', 'off');
      const level = Math.max(1, Math.round(wanted * 2.54));
      if (isQuiet) return ask('levelControl', 'moveToLevel', { level, ...SWEEP, ...WHILE_OFF });
      return ask('levelControl', 'moveToLevelWithOnOff', {
        ...{ level, ...SWEEP, optionsMask: {}, optionsOverride: {} },
      });
    }
    case 'colour': {
      const { hue, saturation } = value as { hue: number; saturation: number };
      const found = at('colorControl');
      if (found === null) return null;
      if (has(found.state, 'hueSaturation'))
        return ask('colorControl', 'moveToHueAndSaturation', {
          ...{ hue: Math.round((hue / 360) * 254), saturation: Math.round(saturation * 2.54) },
          ...{ ...SWEEP, ...WHILE_OFF },
        });
      const { x, y } = pointOf(hue, saturation);
      return ask('colorControl', 'moveToColor', {
        ...{ colorX: Math.round(x * 65_536), colorY: Math.round(y * 65_536), ...SWEEP, ...WHILE_OFF },
      });
    }
    case 'white':
      return ask('colorControl', 'moveToColorTemperature', (c) => {
        const least = num(c['colorTempPhysicalMinMireds']) ?? 1;
        const most = num(c['colorTempPhysicalMaxMireds']) ?? 65_279;
        const mireds = Math.min(Math.max(Math.round(1e6 / Number(value)), least), most);
        return { colorTemperatureMireds: mireds, ...SWEEP, ...WHILE_OFF };
      });
    case 'target': {
      const cooling = num(at('thermostat')?.state['systemMode']) === 3;
      const name = cooling ? 'occupiedCoolingSetpoint' : 'occupiedHeatingSetpoint';
      return write('thermostat', { [name]: Number(value) * 10 });
    }
    case 'mode': {
      const mode = Object.entries(THERMOSTAT_MODES).find(([, word]) => word === value);
      return mode === undefined ? null : write('thermostat', { systemMode: Number(mode[0]) });
    }
    case 'lock':
      return value === 'locked' ? ask('doorLock', 'lockDoor', {}) : null;
    case 'cover':
      if (t.kind !== 'blind') return null;
      return value === 'stop'
        ? ask('windowCovering', 'stopMotion')
        : ask('windowCovering', 'goToLiftPercentage', {
            liftPercent100thsValue: (100 - Number(value)) * 100,
          });
    case 'vacuum':
      if (value === 'docked') return ask('rvcOperationalState', 'goHome');
      if (value === 'paused') return ask('rvcOperationalState', 'pause');
      return ask('rvcRunMode', 'changeToMode', (c) => {
        const modes = (c['supportedModes'] ?? []) as { mode: number; modeTags?: { value: number }[] }[];
        const cleaning = modes.find((m) => m.modeTags?.some((g) => g.value === 0x4001) === true);
        return cleaning === undefined ? null : { newMode: cleaning.mode };
      });
    case 'sensor':
    case 'energy':
    case 'media':
    case 'camera':
      return null;
  }
}
