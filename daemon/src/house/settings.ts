import type { HousePart } from '@xinu/proto';
import type { Fact, Said } from './facts.ts';
import type { Property, Verb } from './grammar.ts';
import type { Ability, Value } from './model.ts';

export interface Setting {
  ability: Ability;
  value: Value;
}

/** "at 7" is an hour as well as a level behind "on", and as well as a position of blinds. Code does not guess. */
const HOURS = 24;
/** What a thermostat of a home is ever put to, in degrees. */
const DEGREES = { min: 5, max: 40 } as const;

/**
 * What a verb and the facts beside a thing ask of it. Null when they do not fit together or say more than one thing: the
 * verb alone never does, because a model can still ask what was meant. `parts` are what the words name.
 */
export function settingsOf(
  verb: Verb | null,
  facts: readonly Fact[],
  parts: readonly HousePart[],
): Setting[] | null {
  const of = <K extends Fact['is']>(is: K): Extract<Fact, { is: K }>[] =>
    facts.filter((f): f is Extract<Fact, { is: K }> => f.is === is);
  const [powers, ways, states, abouts, values] = [
    of('power'),
    of('way'),
    of('state'),
    of('about'),
    of('value'),
  ];
  // "Turn on the light on" says it twice, and "on and off" says two things.
  if ([powers, ways, states].some((l) => new Set(l.map((f) => f.to)).size > 1) || abouts.length > 1)
    return null;
  const [power, way, state, about] = [powers[0]?.to, ways[0]?.to, states[0]?.to, abouts[0]?.what];
  const isFully = of('fully').length > 0;
  const only = (...kinds: Fact['is'][]): boolean => facts.every((f) => kinds.includes(f.is));
  const all = (ability: Ability): boolean =>
    parts.length > 0 && parts.every((p) => p.abilities.includes(ability));
  const one = (ability: Ability, value: Value): Setting[] => [{ ability, value }];
  const numbers = values.flatMap((v) => ('n' in v.said ? [v.said] : []));
  const [number] = numbers;
  const isMaybeTime = values.some((v) => v.isAt && isHour(v.said));

  const measured = (): Setting[] | null => {
    if (values.length === 0 || power === 'off' || numbers.length > 1) return null;
    const out = values.map((v) => settingOf(v.said, about, parts));
    if (isMaybeTime && (power === 'on' || out.some((s) => s?.ability === 'cover'))) return null;
    const isTwice = new Set(out.map((s) => s?.ability)).size < out.length;
    return isTwice || out.some((s) => s === null) ? null : out.filter((s) => s !== null);
  };

  switch (verb) {
    case 'lock':
    case 'unlock':
      return facts.length === 0 ? one('lock', verb === 'lock' ? 'locked' : 'unlocked') : null;
    case 'arm':
    case 'disarm':
      return armed(verb === 'arm');
    case 'off':
      return only('power') && power !== 'on' ? one('power', 'off') : null;
    case 'shut':
      if (power === 'off' && only('power')) return one('power', 'off');
      return covered(0);
    case 'open':
      return covered(100);
    case 'close':
      return covered(0);
    case 'start':
      return facts.length === 0 && all('vacuum') ? one('vacuum', 'cleaning') : null;
    case 'dock':
      return only('home') && all('vacuum') ? one('vacuum', 'docked') : null;
    case 'send':
      return facts.length === 1 && only('home') && all('vacuum') ? one('vacuum', 'docked') : null;
    case 'stop':
    case 'pause':
      if (facts.length > 0) return null;
      if (all('media')) return one('media', 'paused');
      if (all('vacuum')) return one('vacuum', 'paused');
      return verb === 'stop' && all('cover') ? one('cover', 'stop') : null;
    case 'resume':
    case 'play':
      if (facts.length > 0) return null;
      if (all('media')) return one('media', 'playing');
      return verb === 'resume' && all('vacuum') ? one('vacuum', 'cleaning') : null;
    case 'dim':
      if (!only('value', 'way', 'about') || number === undefined || number.unit === 'k') return null;
      return allAre('level', measured());
    case 'raise':
    case 'lower':
      if (values.length > 0) return only('value', 'way', 'about') ? measured() : null;
      if (!only('fully') || !all('cover')) return null;
      return one('cover', verb === 'raise' ? 100 : 0);
    case 'set':
    case null:
  }
  if (of('home').length > 0) return null;
  if (values.length > 0) {
    // "half open" is one thing, and "fully" says nothing beside a number.
    if (state !== undefined) return number?.isHalf === true && facts.length === 2 ? covered(100) : null;
    return isFully ? null : measured();
  }
  if (state !== undefined) {
    if (!only('state', 'fully')) return null;
    return state === 'locked' ? one('lock', 'locked') : one('cover', state === 'open' ? 100 : 0);
  }
  if (about !== undefined) return null;
  if (way !== undefined) {
    if (power !== undefined) return null;
    if (all('cover')) return one('cover', way === 'up' ? 100 : 0);
    return way === 'up' && isFully && all('level') ? one('level', 100) : null;
  }
  return power === undefined || !only('power') ? null : one('power', power);

  /** One alarm, by the word that it has itself for this. With two ways to arm it nobody has said which. */
  function armed(isOn: boolean): Setting[] | null {
    const [alarm, ...more] = parts;
    if (alarm?.kind !== 'alarm' || more.length > 0 || facts.length > 0) return null;
    const { modes = [] } = alarm.limits;
    if (modes.length === 0)
      return alarm.abilities.includes('power') ? one('power', isOn ? 'on' : 'off') : null;
    const mine = modes.filter((m) => (isOn ? m === 'armed' : m === 'disarmed' || m === 'off'));
    return mine.length === 1 ? one('mode', mine[0] ?? null) : null;
  }

  /** Open, closed, or as far as he says. "Close them to 40" can be meant both ways. */
  function covered(to: 0 | 100): Setting[] | null {
    if (power !== undefined || way !== undefined || about !== undefined || values.length > 1) return null;
    if (number === undefined) return values.length === 0 && only('fully') ? one('cover', to) : null;
    if (isMaybeTime || (number.unit !== null && number.unit !== '%')) return null;
    return to === 100 || number.isHalf === true ? one('cover', number.n) : null;
  }
}

const allAre = (ability: Ability, settings: Setting[] | null): Setting[] | null =>
  settings?.every((s) => s.ability === ability) === true ? settings : null;
const isHour = (said: Said): boolean => 'n' in said && said.unit === null && said.n <= HOURS;

function settingOf(said: Said, about: Property | undefined, parts: readonly HousePart[]): Setting | null {
  if ('colour' in said)
    return about === undefined || about === 'colour' ? { ability: 'colour', value: said.colour } : null;
  if ('white' in said)
    return about === undefined || about === 'colour' ? { ability: 'white', value: said.white } : null;
  const { n, unit } = said;
  if (unit === 'k') return about === undefined || about === 'colour' ? { ability: 'white', value: n } : null;
  if (about === 'colour') return null;
  if (unit === 'c' || unit === 'f' || about === 'target')
    return unit === '%' || (about !== undefined && about !== 'target') ? null : target(n, unit);
  const kinds = new Set(parts.flatMap((p) => numbered(p) ?? []));
  const [kind] = kinds;
  const ability =
    about === 'level' ? 'level' : about === 'volume' ? 'media' : kinds.size === 1 ? kind : undefined;
  if (ability === undefined) return null;
  if (ability === 'target') return unit === null ? target(n, unit) : null;
  if (!Number.isInteger(n) || n > 100) return null;
  return { ability, value: ability === 'media' ? { volume: n } : n };
}
function target(n: number, unit: 'c' | 'f' | null | 'k' | '%'): Setting | null {
  const degrees = unit === 'f' ? ((n - 32) * 5) / 9 : n;
  if (degrees < DEGREES.min || degrees > DEGREES.max) return null;
  return { ability: 'target', value: Math.round(degrees * 10) };
}
/** What a bare number means for a thing. */
function numbered(p: HousePart): Ability | undefined {
  if (p.abilities.includes('target')) return 'target';
  if (p.kind === 'blind' && p.abilities.includes('cover')) return 'cover';
  if (p.kind === 'speaker' && p.abilities.includes('media')) return 'media';
  return p.abilities.includes('level') ? 'level' : undefined;
}
