/** The models of the plan, as the program itself lists them (`model/list`, rust-v0.180.0). */
import type { Json } from '@xinu/proto';
import type { Logger } from '../../log.ts';
import type { PlanModel } from '../../models/plan-door.ts';
import { EFFORTS } from '../../models/types.ts';
import type { Program } from './program.ts';
import { objectOf } from './rpc.ts';

const PAGES = 10;
const MOST = 60;
/** What an id of the vendor looks like. One that does not could pass for another. */
const ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/**
 * Asks for the list, and tries each at our stand-in: one with which the program would offer more than our tools is left
 * out, as no talk could begin with it. That try also tells the size of its window, which the list does not.
 */
export async function modelsOf(program: Program, log: Logger): Promise<PlanModel[]> {
  const listed: PlanModel[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < PAGES; page++) {
    const r = await program.line.ask('model/list', {
      includeHidden: false,
      ...(cursor === null ? {} : { cursor }),
    });
    listed.push(...(Array.isArray(r['data']) ? r['data'] : []).flatMap(modelOf));
    cursor = typeof r['nextCursor'] === 'string' ? r['nextCursor'] : null;
    if (cursor === null) break;
  }
  const good: PlanModel[] = [];
  for (const m of listed.slice(0, MOST)) {
    try {
      const { contextTokens } = await program.look(m.id, []);
      good.push({ ...m, ...(contextTokens === null ? {} : { contextTokens }) });
    } catch (e) {
      log.error('codex_plan.model', e, { model: m.id });
      if (!program.isUp) throw e;
    }
  }
  return good;
}

function modelOf(raw: Json): PlanModel[] {
  const m = objectOf(raw);
  const id = m?.['model'];
  if (m === null || typeof id !== 'string' || !ID.test(id) || m['hidden'] === true) return [];
  const levels = (Array.isArray(m['supportedReasoningEfforts']) ? m['supportedReasoningEfforts'] : []).map(
    (e) => objectOf(e)?.['reasoningEffort'],
  );
  const { displayName, description, inputModalities } = m;
  return [
    {
      id,
      ...(typeof displayName === 'string' ? { name: plain(displayName, 80) } : {}),
      ...(typeof description === 'string' ? { description: plain(description, 200) } : {}),
      ...(m['isDefault'] === true ? { isDefault: true } : {}),
      efforts: EFFORTS.filter((e) => levels.includes(e)),
      takesImages: Array.isArray(inputModalities) && inputModalities.includes('image'),
    },
  ];
}
/** Text from outside, for one line of a page. */
const plain = (text: string, most: number): string =>
  text
    .replace(/[\p{C}\s]+/gu, ' ')
    .trim()
    .slice(0, most);
