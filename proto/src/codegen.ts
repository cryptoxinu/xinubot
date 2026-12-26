import { existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { generateHelperSchema } from './gen-helper-schema.ts';
import { compareWithContracts, generateInventory } from './gen-inventory.ts';
import { generateSwift, generateSwiftTypeList } from './gen-swift.ts';
import { generateAdditions, generateIndex, generateReceived } from './gen-ts.ts';
import { generateChecks, generateValidators } from './gen-validators.ts';
import { type Problem, lintSchema } from './lint.ts';
import { generateFixtures } from './samples.ts';
import { buildSchema, readRaw } from './schema.ts';

const TS = 'proto/gen/ts';
const PACKAGE = 'apps/shared/Packages/XinuProtocol';
const SWIFT = `${PACKAGE}/Sources/XinuProtocol`;
const HELPER = 'apps/mac/Packages/HelperCore/Sources/Schema/HelperSchemaText.swift';

/** Every generated file by its path. Throws when the schema breaks a rule of the linter. */
function generate(root: string): Map<string, string> {
  const raw = readRaw(root);
  const problems = lintSchema(raw);
  if (problems.length > 0) throw new SchemaError(problems);
  const schema = buildSchema(raw);
  return new Map([
    [`${TS}/index.ts`, generateIndex(schema)],
    [`${TS}/received.ts`, generateReceived(schema)],
    [`${TS}/additions.ts`, generateAdditions(schema)],
    [`${TS}/validators.ts`, generateValidators(schema)],
    [`${TS}/checks.ts`, generateChecks(schema)],
    ['proto/INVENTORY.md', generateInventory(schema)],
    ['proto/fixtures/types.json', generateFixtures(schema)],
    [`${PACKAGE}/Tests/XinuProtocolTests/AllTypes.swift`, generateSwiftTypeList(schema)],
    [HELPER, generateHelperSchema(schema)],
    ...Object.entries(generateSwift(schema)).map(([name, text]): [string, string] => [
      `${SWIFT}/${name}`,
      text,
    ]),
  ]);
}

class SchemaError extends Error {
  readonly problems: Problem[];
  constructor(problems: Problem[]) {
    super('the schema breaks a rule');
    this.problems = problems;
  }
}

function writeAll(files: ReadonlyMap<string, string>, root: string): void {
  for (const [path, text] of files) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

const generated = (root: string): string[] => globSync([`${TS}/*`, `${SWIFT}/*`], { cwd: root });

/** Generates into a temporary folder and names every file that differs, and every name the contracts lack. */
function check(root: string): Problem[] {
  const files = generate(root);
  const dir = mkdtempSync(join(tmpdir(), 'xinu-codegen-'));
  try {
    writeAll(files, dir);
    const stale = [...files.keys()].filter((path) => {
      const committed = join(root, path);
      return !existsSync(committed) || !readFileSync(committed).equals(readFileSync(join(dir, path)));
    });
    const extra = generated(root).filter((path) => !files.has(path));
    const contracts = readFileSync(join(root, 'docs/plan/07-contracts.md'), 'utf8');
    return [
      ...stale.map((at) => ({ rule: 'stale', at })),
      ...extra.map((at) => ({ rule: 'not-generated', at })),
      ...compareWithContracts(buildSchema(readRaw(root)), contracts),
    ];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const { values } = parseArgs({ options: { check: { type: 'boolean' }, root: { type: 'string' } } });
const root = values.root ?? join(import.meta.dirname, '..', '..');
let problems: Problem[] = [];
try {
  if (values.check === true) {
    problems = check(root);
  } else {
    const files = generate(root);
    for (const path of generated(root)) if (!files.has(path)) rmSync(join(root, path));
    writeAll(files, root);
    console.log(`codegen: ${files.size} files`);
  }
} catch (error) {
  if (!(error instanceof SchemaError)) throw error;
  problems = error.problems;
}
for (const p of problems) console.error(`${p.rule} ${p.at}`);
if (problems.length > 0) {
  console.error(`codegen: ${problems.length} problem(s)`);
  process.exitCode = 1;
} else if (values.check === true) {
  console.log('codegen:check: clean');
}
