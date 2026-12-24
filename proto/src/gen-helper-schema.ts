import { HEADER } from './gen-ts.ts';
import { plain } from './gen-validators.ts';
import { type Node, type Schema, getDef, refName } from './schema.ts';

/** Every type that a node names, directly or through another one. */
function reach(schema: Schema, n: Node, seen: Set<string>): void {
  if (n.$ref !== undefined) {
    const name = refName(n.$ref);
    if (seen.has(name)) return;
    seen.add(name);
    reach(schema, getDef(schema, name).node, seen);
  }
  for (const inner of [
    ...(n.oneOf ?? []),
    ...Object.values(n.properties ?? {}),
    ...(n.items ? [n.items] : []),
  ])
    reach(schema, inner, seen);
}

/**
 * The checks of the helper operations for Xinu Host, as data. The generated Swift types read what a newer daemon sends
 * and let an unknown field pass; the helper must refuse one (SEC-057).
 */
export function generateHelperSchema(schema: Schema): string {
  const seen = new Set<string>();
  const methods = Object.fromEntries(
    Object.entries(schema.methods).map(([name, m]) => {
      reach(schema, m.params, seen);
      reach(schema, m.result, seen);
      return [
        name,
        {
          from: m.from,
          changes: m.changes,
          params: plain(schema, m.params),
          result: plain(schema, m.result),
        },
      ];
    }),
  );
  const names = [...seen].sort();
  const $defs = Object.fromEntries(names.map((n) => [n, plain(schema, getDef(schema, n).node)]));
  const lines = ['{"methods":{', ...list(methods), '},"$defs":{', ...list($defs), '}}'];
  return `${HEADER}// swift-format-ignore-file\n\nlet helperSchemaText = #"""\n${lines.map((l) => `  ${l}`).join('\n')}\n  """#\n`;
}

/** One entry a line, so that a change shows as one line. */
function list(o: Record<string, unknown>): string[] {
  const entries = Object.entries(o);
  return entries.map(
    ([k, v], i) => `${JSON.stringify(k)}:${JSON.stringify(v)}${i === entries.length - 1 ? '' : ','}`,
  );
}
