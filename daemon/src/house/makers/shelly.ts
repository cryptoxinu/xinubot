import type { JsonObject } from '@xinu/proto';
import type { Done, Thing } from '../describe/run.ts';
import { type Ability, type Value, isWhatWasAsked } from '../model.ts';
import type { NearAsk } from '../accounts.ts';
import {
  type AskMaker,
  type Coded,
  type Wish,
  about,
  after,
  isObject,
  numberOf,
  objectOf,
  onOff,
  refused,
  share,
  statesOf,
  textOf,
  told,
} from './coded.ts';

// The devices of Shelly from their second generation on: JSON-RPC over plain HTTP at /rpc (shelly-api-docs.shelly.cloud,
// read 2026-12-28). One device has a component for each of its outputs, such as "switch:0". A first generation speaks
// otherwise and does not announce itself so.

const COMPONENT = /^(switch|light|cover):(\d{1,2})$/;
const CALLED = { switch: 'Switch', light: 'Light', cover: 'Cover' } as const;
type Sort = keyof typeof CALLED;

/** The device understood, and did not do it. */
class SaidNo extends Error {}

async function call(ask: AskMaker, method: string, params: JsonObject, what: NearAsk): Promise<JsonObject> {
  const body = told(await ask({ method: 'POST', path: '/rpc', json: { id: 1, method, params } }, what));
  if (isObject(body) && body['error'] !== undefined) throw new SaidNo(method);
  return objectOf(objectOf(body)['result']);
}

/** One output, by what its status and its set-up say. */
function outputOf(
  device: { id: string; name: string; model: string; isPlug: boolean; isAlone: boolean },
  key: string,
  status: JsonObject,
  config: JsonObject,
): Thing[] {
  const [, sort, n] = COMPONENT.exec(key) ?? [];
  if (sort === undefined) return [];
  const own = textOf(config['name']);
  const name = own !== '' ? own : device.isAlone ? device.name : `${device.name} ${Number(n) + 1}`;
  const states = readingsOf(sort as Sort, status);
  const isMetered = numberOf(status['apower']) !== undefined;
  const can: Ability[] =
    sort === 'cover'
      ? ['cover']
      : [
          'power',
          ...(sort === 'light' ? (['level'] as const) : []),
          ...(isMetered ? (['energy'] as const) : []),
        ];
  return [
    {
      ...{ ref: `${device.id}/${key}`, name, model: device.model, answers: true },
      ...{ abilities: can, states: statesOf(states) },
      kind: sort === 'cover' ? 'blind' : sort === 'light' ? 'light' : device.isPlug ? 'plug' : 'switch',
      // What hangs on a relay in the wall no Shelly knows. It may be the motor of a gate.
      ...(sort === 'light' || device.isPlug ? {} : { unsaid: true }),
    },
  ];
}
function readingsOf(sort: Sort, status: JsonObject): Partial<Record<Ability, Value | undefined>> {
  const watts = numberOf(status['apower']);
  if (sort === 'cover') return { cover: coverOf(status) };
  return {
    power: onOff(status['output']),
    ...(sort === 'light' ? { level: share(numberOf(status['brightness'])) } : {}),
    ...(watts === undefined ? {} : { energy: { watts: Math.round(watts) } }),
  };
}
/** One that was never calibrated knows only its two ends. Between them nobody can say where it is. */
function coverOf(status: JsonObject): Value {
  const state = textOf(status['state']);
  const at = numberOf(status['current_pos']);
  const position = at ?? (state === 'open' ? 100 : state === 'closed' ? 0 : undefined);
  if (position === undefined) return null;
  return { position: Math.round(position), moving: state === 'opening' || state === 'closing' };
}

function actOf(sort: Sort, id: number, { ability, value, quiet }: Wish): [string, JsonObject] | null {
  const name = CALLED[sort];
  if (ability === 'power' && sort !== 'cover') return [`${name}.Set`, { id, on: value === 'on' }];
  if (ability === 'level' && sort === 'light') {
    if (value === 0) return [`${name}.Set`, { id, on: false }];
    return [`${name}.Set`, { id, ...(quiet ? {} : { on: true }), brightness: value }];
  }
  if (ability !== 'cover' || sort !== 'cover') return null;
  if (value === 'stop') return ['Cover.Stop', { id }];
  // To its ends it goes without knowing where it is.
  if (value === 100) return ['Cover.Open', { id }];
  return value === 0 ? ['Cover.Close', { id }] : ['Cover.GoToPosition', { id, pos: value }];
}

export const SHELLY: Coded = {
  d: about({
    ...{ slug: 'shelly', name: 'Shelly', origin: 'near:shelly', kind: 'switch' },
    can: {
      reads: ['what this Shelly has switched, and how much power runs through it'],
      asks: ['Switch, dim, and move blinds'],
    },
  }),
  sign: 'shelly',
  async list(ask) {
    const info = await call(ask, 'Shelly.GetDeviceInfo', {}, 'question');
    const id = textOf(info['id']);
    if (!/^[a-z0-9-]{3,64}$/i.test(id)) return [];
    const [status, config] = [
      await call(ask, 'Shelly.GetStatus', {}, 'question'),
      await call(ask, 'Shelly.GetConfig', {}, 'question'),
    ];
    const outputs = Object.keys(status).filter((k) => COMPONENT.test(k));
    const app = textOf(info['app']);
    const device = {
      ...{ id, model: app, isPlug: /plug/i.test(app), isAlone: outputs.length === 1 },
      name: textOf(info['name']) || `Shelly ${app}`.trim(),
    };
    return outputs.flatMap((k) => outputOf(device, k, objectOf(status[k]), objectOf(config[k])));
  },
  async act(ask, w): Promise<Done> {
    const at = w.ref.indexOf('/');
    const [, sort, n] = COMPONENT.exec(w.ref.slice(at + 1)) ?? [];
    const id = Number(n);
    const does = sort === undefined ? null : actOf(sort as Sort, id, w);
    if (does === null) return refused;
    try {
      // An address at home may belong to another device since: what is meant for one never moves another.
      const { id: who } = await call(ask, 'Shelly.GetDeviceInfo', {}, 'question');
      if (who !== w.ref.slice(0, at)) return refused;
      await call(ask, ...does, 'act');
    } catch (e) {
      if (e instanceof SaidNo) return refused;
      throw e;
    }
    const status = await after(call(ask, `${CALLED[sort as Sort]}.GetStatus`, { id }, 'question'));
    if (status === null) return { result: 'sent', also: [] };
    const said = readingsOf(sort as Sort, status);
    const isDark = w.ability === 'level' && w.value === 0;
    const now = said[isDark ? 'power' : w.ability];
    const isSo =
      now !== undefined && isWhatWasAsked(isDark ? 'power' : w.ability, isDark ? 'off' : w.value, now);
    const also = statesOf(said).filter((s) => s.ability !== w.ability && s.ability !== 'energy');
    return { result: isSo ? 'confirmed' : 'sent', also };
  },
};
