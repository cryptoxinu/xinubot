import { readFileSync } from 'node:fs';
import { DocFault } from './limits.ts';
import { parse } from './parse.ts';
import { INPUT, REQUEST, type Request, type Said } from './request.ts';

/**
 * The parser: a program of its own that reads one file, answers one question and ends (L45, rule 1). It is started in
 * the sandbox of a job, in a folder with these two files, and says one line of JSON.
 */
async function main(): Promise<Said> {
  try {
    const { ask, ...file } = JSON.parse(readFileSync(REQUEST, 'utf8')) as Request;
    return { ok: await parse(readFileSync(INPUT), file, ask) };
  } catch (e) {
    if (e instanceof DocFault) return { fault: { code: e.code, message: e.message } };
    return { failed: e instanceof Error ? e.name : 'unknown' };
  }
}
process.stdout.write(JSON.stringify(await main()));
