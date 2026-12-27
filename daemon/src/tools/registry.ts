import type { EffectSpec } from '../engine/types.ts';
import { registerEffect } from '../engine/registry.ts';
import { XinuError } from '../errors.ts';
import { Registry } from '../registry.ts';
import { wordsFault } from './not-yet.ts';
import type { DeferredSource, Tool, ToolContext, ToolRegistry } from './types.ts';

export const TOOL_MS = 60_000;
const MAX_SUMMARY = 100;
const NAME = /^[a-z][a-z0-9_]{0,63}$/;

const tools = new Registry<string, Tool>('tool');
const sources = new Registry<string, DeferredSource>('tool source');

const matches = (pattern: string, name: string): boolean =>
  pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : name === pattern;

/** Every tool of the daemon, with the module that brought it. */
export class Tools implements ToolRegistry {
  register(t: Tool): void {
    const wrong = faultOf(t);
    if (wrong !== null) throw new XinuError('invalid_argument', `the tool ${t.name}: ${wrong}`);
    tools.add(t.name, t);
    for (const [operation, o] of Object.entries(t.operations)) {
      if (o.engineOnly === true) continue; // the lane that owns it registers it, with what the engine needs to send it
      registerEffect({
        ...{ tool: t.name, operation, timeoutMs: o.timeoutMs ?? TOOL_MS, by: 'run' },
        ...(t.precheck === undefined
          ? {}
          : { precheck: (a) => t.precheck?.(operation, a) ?? Promise.resolve() }),
        ...(t.lookup === undefined || t.looksUp?.includes(operation) === false
          ? {}
          : { lookup: (a) => t.lookup?.(operation, a) ?? Promise.resolve('unknown') }),
        ...(t.comesLate === undefined ? {} : { comesLate: t.comesLate }),
        ...(t.about === undefined ? {} : { about: t.about }),
      } satisfies EffectSpec);
    }
  }

  addSource(s: DeferredSource): void {
    sources.add(s.pattern, s);
    registerEffect({
      ...{ tool: s.pattern, operation: '*', timeoutMs: s.timeoutMs ?? TOOL_MS, by: 'run' },
      ...(s.precheck === undefined ? {} : { precheck: (a) => s.precheck?.(a) ?? Promise.resolve() }),
    });
  }

  all(): Tool[] {
    return tools.keys().flatMap((k) => tools.get(k) ?? []);
  }
  sources(): { source: DeferredSource; module: string }[] {
    return sources.keys().flatMap((k) => {
      const source = sources.get(k);
      return source === undefined ? [] : [{ source, module: sources.moduleOf(k) ?? '' }];
    });
  }

  /** The module to start before this tool is used; null when nobody has the name. */
  moduleOf(name: string): string | null {
    const own = tools.moduleOf(name);
    return own ?? this.sources().find(({ source }) => matches(source.pattern, name))?.module ?? null;
  }

  async find(name: string, ctx: ToolContext): Promise<Tool | null> {
    const own = tools.get(name);
    if (own !== undefined) return own;
    const from = this.sources().find(({ source }) => matches(source.pattern, name));
    return (await from?.source.resolve(name, ctx)) ?? null;
  }
}

/** Why this is no tool, for whoever wrote it. */
function faultOf(t: Tool): string | null {
  if (!NAME.test(t.name)) return 'its name is not made of small letters, digits and _';
  if ((t.localSummary ?? '').length > MAX_SUMMARY) return `its summary is over ${MAX_SUMMARY} characters`;
  const ops = Object.entries(t.operations);
  if (ops.length === 0) return 'it has no operation';
  if (t.lookup !== undefined && (t.about ?? '').trim() === '')
    return 'it looks up what came of a change, and does not say what it changes';
  for (const [row, words] of Object.entries(t.notYet ?? {})) {
    const wrong = wordsFault(words);
    if (wrong !== null) return `the row ${row} of notYet ${wrong}`;
  }
  for (const [name, o] of ops) {
    if (!NAME.test(name)) return `the name of the operation ${name}`;
    if (o.schema['type'] !== 'object') return `the arguments of ${name} are not an object`;
    const fields = o.schema['properties'];
    if (typeof fields === 'object' && fields !== null && 'op' in fields)
      return `${name} has a field op, which names the operation`;
    if (o.notYet !== undefined && !Object.hasOwn(t.notYet ?? {}, o.notYet))
      return `${name} names a row of notYet that is not there`;
    if (o.effect === 'external_effect' && o.engineOnly !== true && t.facts === undefined)
      return `${name} has an effect outside, and the tool states no facts`;
  }
  return null;
}
