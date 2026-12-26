import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lintSchema } from '../../../proto/src/lint.ts';
import { type Node, type RawFile, type RawSchema, readRaw } from '../../../proto/src/schema.ts';
import { ROOT } from '../../src/lib.ts';
import type { KeptProtocol } from '../../src/released/proto-diff.ts';
import { type BreakRow, checkProtocol } from '../../src/released/protocol.ts';

type Change = (o: {
  /** A type of any file. */
  def: (name: string) => Node;
  fields: (name: string) => Record<string, Node>;
  file: (name: string) => Required<RawFile>;
}) => void;

/** The committed schema after a change, in this range. */
function kept(min = 1, max = 1, change: Change = () => undefined): KeptProtocol {
  const files: RawSchema = structuredClone(readRaw(ROOT));
  const file = (name: string): Required<RawFile> => files[name] as Required<RawFile>;
  const def = (name: string): Node =>
    (Object.values(files) as RawFile[]).map((f) => f.$defs?.[name]).find((n) => n !== undefined) ??
    assert.fail(`no type ${name}`);
  change({ file, def, fields: (name) => def(name).properties ?? assert.fail(name) });
  return { protocol: { min, max }, files };
}
const flag = (since?: number): Node => ({
  type: 'boolean',
  ...(since === undefined ? {} : { 'x-since': since }),
});

/** The rules that this build breaks against one release that was kept, and what is said of each. */
function after(now: KeptProtocol, was = kept(), rows: BreakRow[] = []): string[] {
  return checkProtocol(now, [{ version: '0.1.0', kept: was }], rows).map((f) => `${f.rule}: ${f.note}`);
}
const says = (found: string[], pattern: RegExp): void =>
  assert.ok(
    found.some((f) => pattern.test(f)),
    `${pattern}: ${found.join('\n')}`,
  );

test('released.proto: the same protocol, and one before any release, say nothing', () => {
  assert.deepEqual(after(kept()), []);
  assert.deepEqual(checkProtocol(kept(), [], []), []);
});

test('released.proto: what an older app would not understand is refused', () => {
  const cases: [RegExp, Change][] = [
    [
      /^breaks-an-app: POST \/threads is gone/,
      ({ file }) => void delete file('routes').routes['POST /threads'],
    ],
    [
      /ThreadRequest\.bot is gone/,
      ({ def, fields }) => {
        delete fields('ThreadRequest')['bot'];
        def('ThreadRequest').required = ['clientOpId', 'space'];
      },
    ],
    // An app has to send it.
    [
      /ThreadRequest\.mood is new and always needed/,
      ({ def, fields }) => {
        fields('ThreadRequest')['mood'] = flag();
        def('ThreadRequest').required?.push('mood');
      },
    ],
    // An app has to find it, and an older daemon does not say it.
    [
      /HealthAnswer\.mood is new and always needed/,
      ({ def, fields }) => {
        fields('HealthAnswer')['mood'] = flag();
        def('HealthAnswer').required?.push('mood');
      },
    ],
    [
      /HealthAnswer\.dates is needed on one side only/,
      ({ def }) => void (def('HealthAnswer').required = ['components']),
    ],
    [
      /StreamPresence\.presence=idle is gone/,
      ({ fields }) => void (fields('StreamPresence')['presence'] = { type: 'string', enum: ['active'] }),
    ],
    [
      /StreamPresence\.timeZone has a narrower limit/,
      ({ fields }) => void (fields('StreamPresence')['timeZone'] = { type: 'string', maxLength: 5 }),
    ],
    [
      /StreamPresence\.timeZone was string and is integer/,
      ({ fields }) => void (fields('StreamPresence')['timeZone'] = { type: 'integer' }),
    ],
    [
      /HealthAnswer\.dates can be empty on one side only/,
      ({ fields }) => void ((fields('HealthAnswer')['dates'] ?? {})['x-nullable'] = true),
    ],
    [
      /MessageBlock=receipt is gone/,
      ({ def }) => {
        const block = def('MessageBlock');
        block.oneOf = (block.oneOf ?? []).filter((m) => !m.$ref?.endsWith('ReceiptBlock'));
      },
    ],
    // What is signed has one form.
    [
      /ApprovalBody\.mood is new in what is signed/,
      ({ fields }) => void (fields('ApprovalBody')['mood'] = flag()),
    ],
    [
      /ApprovalBody\.\w+ has a narrower limit/,
      ({ fields }) => {
        for (const n of Object.values(fields('ApprovalBody')))
          if (n.maxLength !== undefined) n.maxLength += 1;
      },
    ],
    [
      /POST \/threads needs another signature/,
      ({ file }) => {
        const route = file('routes').routes['POST /threads'];
        if (route !== undefined) route.approvalKey = ['grant'];
      },
    ],
    [
      /WS \/stream frame 3 is new, and an older daemon ends the stream/,
      ({ file }) => {
        file('routes').$defs['StreamWave'] = {
          ...{ type: 'object', additionalProperties: false, required: ['type'] },
          properties: { type: { const: 'wave' } },
        };
        file('routes').routes['WS /stream']?.clientFrames?.push({ $ref: '#/$defs/StreamWave' });
      },
    ],
    [/thread\.created is gone/, ({ file }) => void delete file('events').events['thread.created']],
  ];
  for (const [pattern, change] of cases) says(after(kept(1, 1, change)), pattern);
});

test('released.proto: a limit beside a type counts where the type is used', () => {
  const most =
    (type: string, field: string, size: number): Change =>
    ({ fields }) =>
      void ((fields(type)[field] ?? {})['x-maxSize'] = size);
  // Both are a free object, and the comparison meets one of them after the other.
  for (const [type, field] of [
    ['ImportRequest', 'input'],
    ['PriceRequest', 'entry'],
  ] as const) {
    assert.equal(after(kept(1, 1, most(type, field, 100))).length, 1);
    says(after(kept(1, 1, most(type, field, 100))), new RegExp(`${type}\\.${field} has a narrower limit`));
    assert.deepEqual(after(kept(1, 1, most(type, field, 5_000_000))), []);
  }
});

test('released.proto: what an app reads may grow, and get narrower', () => {
  const grown = kept(1, 1, ({ fields, def, file }) => {
    fields('HealthAnswer')['mood'] = flag();
    const code = def('ErrorCode');
    code.enum = [...(code.enum ?? []), 'too_sunny'];
    file('events').events['sun.up'] = { payload: { $ref: 'common.json#/$defs/ErrorBody' } };
  });
  assert.deepEqual(after(grown), []);
});

test('released.since: what an app sends says since when, and the protocol goes up by one with it', () => {
  const field =
    (since?: number): Change =>
    ({ fields }) =>
      void (fields('ThreadRequest')['mood'] = flag(since));
  says(after(kept(1, 1, field())), /^new-without-since: ThreadRequest\.mood .* It needs x-since 2$/);
  // The number of a release that is out already: its daemon would refuse the field.
  says(after(kept(1, 2, field(2)), kept(1, 2)), /^new-without-since: ThreadRequest\.mood .* x-since 3$/);
  assert.deepEqual(after(kept(1, 2, field(2))), []);
  assert.deepEqual(lintSchema(kept(1, 2, field(2)).files, 2), []);
  assert.deepEqual(
    lintSchema(kept(1, 1, field(2)).files, 1).map((p) => p.rule),
    ['since-value'],
  );
  says(after(kept(1, 2)), /^protocol-raised-for-nothing/);
  says(after(kept(1, 3, field(3))), /^protocol-jumps/);
  // It came with 2 and stays so.
  says(after(kept(1, 2, field()), kept(1, 2, field(2))), /^since-changed/);
  assert.deepEqual(after(kept(1, 2, field(2)), kept(1, 2, field(2))), []);

  const route = (since?: number): Change => {
    const mark = since === undefined ? {} : { 'x-since': since };
    return ({ file }) =>
      void (file('routes').routes['GET /features'] = {
        auth: 'device',
        mutation: false,
        response: { 'x-json': true },
        ...mark,
      });
  };
  says(after(kept(1, 1, route())), /^new-without-since: GET \/features/);
  assert.deepEqual(after(kept(1, 2, route(2))), []);

  const value = (since?: number): Change => {
    const mark = since === undefined ? {} : { 'x-valuesSince': { away: since } };
    return ({ fields }) =>
      void (fields('StreamPresence')['presence'] = {
        type: 'string',
        enum: ['active', 'idle', 'away'],
        ...mark,
      });
  };
  says(after(kept(1, 1, value())), /^new-without-since: StreamPresence\.presence=away/);
  assert.deepEqual(after(kept(1, 2, value(2))), []);
});

test('released.breaks: a break needs its reason, and an app that is told that it is too old', () => {
  const gone: Change = ({ file }) => void delete file('routes').routes['POST /threads'];
  const row = { min: 2, reason: 'Talks begin in another way.', what: ['POST /threads'] };
  // The row alone is not enough: the app would still speak.
  says(after(kept(1, 1, gone), kept(), [row]), /^breaks-an-app/);
  says(after(kept(2, 2, gone)), /^break-without-reason: an app of 0\.1\.0 is too old now/);
  says(
    after(kept(2, 2, gone), kept(), [{ ...row, what: [] }]),
    /^break-without-reason: POST \/threads is gone/,
  );
  says(after(kept(2, 2, gone), kept(), [{ ...row, reason: ' ' }]), /^break-row/);
  assert.deepEqual(after(kept(2, 2, gone), kept(), [row]), []);
  says(after(kept(1, 1), kept(1, 2)), /^protocol-went-back/);
});

test('released.proto: the last two releases count, and the ones before do not', () => {
  const needs: Change = ({ fields }) => void (fields('ThreadRequest')['old'] = flag());
  const list = (n: number) =>
    ['0.4.0', '0.3.0', '0.2.0'].map((version, i) => ({
      version,
      kept: i === n ? kept(1, 1, needs) : kept(),
    }));
  for (const [n, count] of [
    [1, 1],
    [2, 0],
  ] as const) {
    const found = checkProtocol(kept(), list(n), []);
    assert.equal(found.length, count, JSON.stringify(found));
  }
});
