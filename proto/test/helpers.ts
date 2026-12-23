import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Json } from '../gen/ts/index.ts';
import * as validators from '../gen/ts/validators.ts';
import type { Validator } from '../src/validator.ts';

export const ROOT = join(import.meta.dirname, '..', '..');

export const readJson = (path: string): unknown => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));

export interface Fixture {
  type: string;
  value: Json;
}
export const fixtures = readJson('proto/fixtures/types.json') as Fixture[];

export function validatorOf(type: string): Validator<unknown> {
  const found = (validators as unknown as Record<string, Validator<unknown> | undefined>)[`validate${type}`];
  if (found === undefined) throw new Error(`no validator for ${type}`);
  return found;
}
