import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

/** The data of a file of invented things, for tests and evaluations. */
export const yamlFile = <T>(path: string): T => parse(readFileSync(path, 'utf8')) as T;
