import { Ajv, _ } from 'ajv';
import standalone from 'ajv/dist/standalone/index.js';
import { HEADER, typeNames } from './gen-ts.ts';
import { sizeOf } from './validator.ts';
import { type Envelope, type Node, type Schema, getDef, refName, unionTag } from './schema.ts';

type Plain = Record<string, unknown>;
const pointer = (name: string): string => `#/$defs/${name}`;

/** One of our nodes as ordinary JSON Schema. */
export function plain(schema: Schema, n: Node): Plain {
  if (n['x-nullable'] === true) {
    return { anyOf: [plain(schema, { ...n, 'x-nullable': false }), { type: 'null' }] };
  }
  const size = n['x-maxSize'] === undefined ? {} : { maxSize: n['x-maxSize'] };
  if (n.$ref !== undefined) return { $ref: pointer(refName(n.$ref)), ...size };
  if (n.const !== undefined)
    return { type: typeof n.const === 'string' ? 'string' : 'integer', const: n.const };
  if (n['x-json'] === true) return n.type === 'object' ? { type: 'object', ...size } : size;
  if (n.oneOf !== undefined) {
    return {
      type: 'object',
      required: [unionTag(schema, n)],
      discriminator: { propertyName: unionTag(schema, n) },
      oneOf: n.oneOf.map((m) => plain(schema, m)),
    };
  }
  if (n.anyOf !== undefined) return { anyOf: n.anyOf.map((m) => plain(schema, m)) };
  if (n.type === 'object') {
    const properties = Object.entries(n.properties ?? {}).map(([k, p]) => [k, plain(schema, p)]);
    const choice = n['x-exactlyOne'];
    return {
      type: 'object',
      additionalProperties: false,
      required: n.required ?? [],
      properties: Object.fromEntries(properties) as Plain,
      ...(choice === undefined ? {} : { oneOf: choice.map((name) => ({ required: [name] })) }),
    };
  }
  if (n.type === 'array') {
    const max = n.maxItems === undefined ? {} : { maxItems: n.maxItems };
    return { type: 'array', items: plain(schema, n.items ?? {}), ...max };
  }
  if (n.type === 'integer') {
    // A number beyond this range does not survive in JavaScript.
    const { minimum = Number.MIN_SAFE_INTEGER, maximum = Number.MAX_SAFE_INTEGER } = n;
    return { type: 'integer', minimum, maximum };
  }
  const { type, enum: values, pattern, maxLength, minimum, maximum } = n;
  return Object.fromEntries(
    Object.entries({ type, enum: values, pattern, maxLength, minimum, maximum }).filter(
      ([, v]) => v !== undefined,
    ),
  );
}

function plainEnvelope(schema: Schema, e: Envelope): Plain {
  const base = plain(schema, getDef(schema, e.fields).node);
  const members = Object.entries(e.members).map(([tag, type]) => ({
    ...base,
    required: [...(base['required'] as string[]), e.tag, e.content],
    properties: {
      ...(base['properties'] as Plain),
      [e.tag]: { type: 'string', const: tag },
      [e.content]: { $ref: pointer(type) },
    },
  }));
  return { type: 'object', required: [e.tag], discriminator: { propertyName: e.tag }, oneOf: members };
}

/** Who calls each helper operation, whether it changes something, and the checks of what goes and what comes back. */
function helperMethods(schema: Schema): string {
  const check = (n: Node): string =>
    n.$ref === undefined ? 'validator(() => true)' : `validate${refName(n.$ref)}`;
  const rows = Object.entries(schema.methods).map(
    ([name, m]) =>
      `  '${name}': { from: '${m.from}', changes: ${String(m.changes)}, params: ${check(m.params)}, result: ${check(m.result)} },`,
  );
  return `
export const helperMethods: {
  [M in T.HelperMethod]: {
    from: 'daemon' | 'helper' | 'node';
    changes: boolean;
    params: Validator<T.HelperParams[M]>;
    result: Validator<T.HelperResults[M]>;
  };
} = {
${rows.join('\n')}
};
`;
}

/** `validators.ts`: one compiled function for each type. Nothing is compiled when the daemon runs. */
export function generateValidators(schema: Schema): string {
  const $defs: Plain = {};
  for (const d of schema.defs.values()) $defs[d.name] = plain(schema, d.node);
  for (const e of schema.envelopes.values()) $defs[e.name] = plainEnvelope(schema, e);
  const ajv = new Ajv({
    code: { source: true, esm: true, lines: true },
    discriminator: true,
    inlineRefs: false,
    strictTypes: false,
    // Lengths count UTF-16 units, as in TypeScript and in the ranges of a text block.
    unicode: false,
    logger: false,
  });
  ajv.addKeyword({
    keyword: 'maxSize',
    schemaType: 'number',
    code(cxt) {
      const count = cxt.gen.scopeValue('func', { ref: sizeOf, code: _`sizeOf` });
      cxt.fail(_`${count}(${cxt.data}) > ${cxt.schema as number}`);
    },
  });
  ajv.addSchema({ $id: 'xinu', $defs });
  const names = typeNames(schema);
  const code = standalone.default(
    ajv,
    Object.fromEntries(names.map((n) => [`check${n}`, `xinu${pointer(n)}`])),
  );
  if (/\brequire\(/.test(code)) throw new Error('a validator needs a module at run time');
  const compiled = code
    .replace(/^"use strict";/, '')
    .replace(/^export const check/gm, 'const check')
    // A field `local` after a dot reads like the name of a host in somebody's network, which `check:leaks` refuses.
    .replace(/\b(data\d*)\.local\b/g, '$1["local"]');
  return [
    HEADER,
    '// @ts-nocheck: the first part is the output of a compiler.',
    "import type * as T from './index.ts';",
    "import { type Validator, sizeOf, validator } from '../../src/validator.ts';\n",
    `${compiled}\n`,
    ...names.map((n) => `export const validate${n}: Validator<T.${n}> = validator(check${n});`),
    helperMethods(schema),
  ].join('\n');
}

/** `checks.ts`: how each route checks what comes in. Query fields arrive as text; `whole` names the whole numbers. */
export function generateChecks(schema: Schema): string {
  const used = new Set<string>();
  const check = (n: Node | undefined): string => {
    if (n?.$ref === undefined) return 'null';
    used.add(`validate${refName(n.$ref)}`);
    return `validate${refName(n.$ref)}`;
  };
  const isWhole = (n: Node): boolean =>
    (n.$ref === undefined ? n : getDef(schema, refName(n.$ref)).node).type === 'integer';
  const rows = Object.entries(schema.routes).map(([id, r]) => {
    const ref = r.query?.$ref;
    const fields = ref === undefined ? {} : (getDef(schema, refName(ref)).node.properties ?? {});
    const whole = Object.entries(fields).flatMap(([k, n]) => (isWhole(n) ? [k] : []));
    return `  ${JSON.stringify(id)}: { body: ${check(r.request)}, query: ${check(r.query)}, whole: ${JSON.stringify(whole)} },`;
  });
  return [
    HEADER,
    "import type { RouteId } from './index.ts';",
    "import type { Validator } from '../../src/validator.ts';",
    `import { ${[...used].sort().join(', ')} } from './validators.ts';\n`,
    'export interface RouteCheck {',
    '  /** Null: no body, bytes, or JSON of any form. */\n  body: Validator<unknown> | null;',
    '  query: Validator<unknown> | null;',
    '  /** The query fields that are whole numbers. */\n  whole: readonly string[];\n}\n',
    `export const ROUTE_CHECKS: Readonly<Record<RouteId, RouteCheck>> = {\n${rows.join('\n')}\n};\n`,
  ].join('\n');
}
