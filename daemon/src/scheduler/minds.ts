import type { AutomationModel } from '@xinu/proto';
import { originOf } from '../engine/origin.ts';
import type { Reader } from '../engine/rows.ts';
import { onThisMachine } from '../models/profiles.ts';
import type { ModelRef } from '../models/types.ts';
import { aloneChain, withSignIns } from '../runtime/alone-chain.ts';
import type { Automation } from './automation.ts';
import type { Parts } from './parts.ts';
import { causeOf } from './registries.ts';
import { findAutomation } from './rows.ts';

/** Whether what it is asked leaves this Mac. A sign-in that nobody knows any more counts as one elsewhere. */
function isCloud(r: Reader, { profile }: ModelRef): boolean {
  const row = r.prepare('SELECT config FROM accounts WHERE id = ?').get([profile ?? '']);
  const { provider } = JSON.parse(String(row?.['config'] ?? '{}')) as {
    provider?: { baseUrl?: unknown; socket?: unknown; wire?: unknown };
  };
  if (typeof provider?.socket === 'string') return provider.wire !== 'openai_compatible';
  if (typeof provider?.baseUrl !== 'string' || !onThisMachine(provider.baseUrl)) return true;
  // The Claude proxy door accepts HTTPS, never the plain HTTP of a local model server.
  return provider.wire === 'anthropic' && provider.baseUrl.startsWith('https://');
}

/**
 * Who is asked for it, in the order in which a run asks them (`aloneChain`), a plan of the owner's among them where their
 * leave covers this work. Null: it asks none.
 */
export function mindsOf(
  p: Pick<Parts, 'modelControl' | 'modelChoice' | 'planLeaves'>,
  r: Reader,
  a: Automation,
  { bot, mandateId }: { bot: string; mandateId: string | null },
): AutomationModel[] | null {
  if (a.prompt === undefined && a.budget.perDayMicro === 0) return null;
  const { space } = a.delivery;
  const control = p.modelControl();
  const choice = p.modelChoice();
  const own = withSignIns(control, a.models ?? [], space).filter((ref) => choice?.mayAsk(bot, ref) ?? true);
  // What was chosen for its own talk counts there, too.
  const threadId = findAutomation(r, { bot, slug: a.slug })?.threadId ?? undefined;
  // A leave speaks of the owner's own work, and not of what a mail or a call of somebody else begins.
  const isOwners = originOf(causeOf(a.trigger)) === 'owner';
  const work = { bot, automation: a.slug, mandate: mandateId };
  const isCovered = (account?: string): boolean => isOwners && p.planLeaves().coversWork(r, work, account);
  const itself = true as const;
  const alone = { plans: isCovered(), budgetMicro: a.budget.perRunMicro };
  const where = { bot, space, itself, alone, ...(threadId === undefined ? {} : { threadId }) };
  const found = choice?.resolve(a.model === 'background' ? 'background' : 'talk', where);
  const minds = aloneChain(control, own, found?.chain ?? [], isCovered).map((ref): AutomationModel => {
    const isOwn = own.some(
      (x) => x.provider === ref.provider && x.model === ref.model && x.profile === ref.profile,
    );
    return {
      ...{ name: choice?.nameOf(ref) ?? ref.model, isCloud: isCloud(r, ref) },
      ...(!isOwn && found?.automatic !== undefined ? { byTask: true } : {}),
    };
  });
  // The same one through another sign-in is no other one to the owner.
  const all = minds.filter(
    (m, i) => minds.findIndex((x) => x.name === m.name && x.isCloud === m.isCloud) === i,
  );
  return all.length === 0 ? null : all;
}

const place = (m: AutomationModel): string => `${m.name} (${m.isCloud ? 'in the cloud' : 'on this Mac'})`;
/** The same in words, for the sheet. */
export function mindWords(minds: readonly AutomationModel[]): string {
  const [fixed, open] = [minds.filter((m) => m.byTask !== true), minds.filter((m) => m.byTask === true)];
  return [
    ...fixed.map(place),
    ...(open.length === 0 ? [] : [`whoever suits the task, as it stands ${open.map(place).join(', ')}`]),
  ].join(', then ');
}
