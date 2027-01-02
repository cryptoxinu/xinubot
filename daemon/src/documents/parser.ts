import { readFileSync, writeFileSync } from 'node:fs';
import { DocFault } from './limits.ts';
import { parse } from './parse.ts';
import { INPUTS, type InputName, MADE, REQUEST, type Request, STATED, type Said } from './request.ts';
import { carryOut } from './work.ts';

/**
 * The parser: a program of its own that reads what lies in its folder, answers one question or does one piece of work,
 * and ends (L45, rule 1). It is started in the sandbox of a job and says one line of JSON.
 */
async function main(): Promise<Said> {
  try {
    const request = JSON.parse(readFileSync(REQUEST, 'utf8')) as Request;
    const bytesOf = (name: InputName): Buffer => readFileSync(INPUTS[name]);
    if ('work' in request) {
      const { made, stated, ...parsed } = await carryOut(request, bytesOf);
      if (made !== undefined) writeFileSync(MADE, made);
      if (stated !== undefined) writeFileSync(STATED, JSON.stringify(stated));
      return { ok: parsed };
    }
    return { ok: await parse(request, bytesOf) };
  } catch (e) {
    if (e instanceof DocFault) return { fault: { code: e.code, message: e.message } };
    return { failed: e instanceof Error ? e.name : 'unknown' };
  }
}
process.stdout.write(JSON.stringify(await main()));
