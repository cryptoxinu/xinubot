import type { AutomationModel } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { onThisMachine } from '../models/profiles.ts';
import type { ModelRef } from '../models/types.ts';
import { aloneChain, withSignIns } from '../runtime/alone-chain.ts';
import type { Automation } from './automation.ts';
import type { Parts } from './parts.ts';
import { findAutomation } from './rows.ts';

/** Whether what it is asked leaves this Mac. A sign-in that nobody knows any more counts as one elsewhere. */
function isCloud(r: Reader, { profile }: ModelRef): boolean {
  const row = r.prepare('SELECT config FROM accounts WHERE id = ?').get([profile ?? '']);
  const { provider } = JSON.parse(String(row?.['config'] ?? '{}')) as {
    provider?: { baseUrl?: unknown; socket?: unknown };
  };
  if (typeof provider?.socket === 'string') return false;
  return typeof provider?.baseUrl !== 'string' || !onThisMachine(provider.baseUrl);
}

/** Who is asked for it, in the order in which a run asks them. Null: it asks none. */
export function mindsOf(
  p: Pick<Parts, 'modelControl' | 'modelChoice'>,
  r: Reader,
  a: Automation,
  bot: string,
): AutomationModel[] | null {
  if (a.prompt === undefined && a.budget.perDayMicro === 0) return null;
  const { space } = a.delivery;
  const control = p.modelControl();
  const choice = p.modelChoice();
  const own = withSignIns(control, a.models ?? [], space);
  // What was chosen for its own talk counts there, too.
  const threadId = findAutomation(r, { bot, slug: a.slug })?.threadId ?? undefined;
  const where = { bot, space, ...(threadId === undefined ? {} : { threadId }) };
  const found = choice?.resolve(a.model === 'background' ? 'background' : 'talk', where);
  const minds = aloneChain(control, own, found?.chain ?? []).map((ref): AutomationModel => {
    const isOwn = own.some(
      (x) => x.provider === ref.provider && x.model === ref.model && x.profile === ref.profile,
    );
    return {
      ...{ name: choice?.nameOf(ref) ?? ref.model, isCloud: isCloud(r, ref) },
      ...(!isOwn && found?.mode === 'automatic' ? { byTask: true } : {}),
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
