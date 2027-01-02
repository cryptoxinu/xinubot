import type { AgentChoice, Json, ModelAgentAnswer, ModelPickerAnswer } from '@xinu/proto';
import type { Client } from '../client.ts';
import { failed, usage } from '../failure.ts';
import type { Output } from '../io.ts';

/** What can be said beside the name of an agent. */
const WORDS: Readonly<Record<string, Record<string, Json>>> = {
  alone: { elsewhere: false },
  efficient: { efficient: true },
  full: { efficient: false },
};

const line = (a: AgentChoice): string =>
  [
    ...[a.profile, a.vendorName, a.name, a.paid === 'plan' ? 'on a plan' : 'paid by use'],
    ...(a.not === undefined ? [] : [a.not.text]),
  ].join('  ');

/** By its id, its own name, or its company where only one sign-in is there. */
function named(agents: readonly AgentChoice[], said: string): AgentChoice {
  const wanted = said.toLowerCase();
  const byName = agents.filter((a) => a.profile === said || a.name.toLowerCase() === wanted);
  const found =
    byName.length > 0
      ? byName
      : agents.filter((a) => [a.vendor, a.vendorName].some((v) => v.toLowerCase() === wanted));
  const [one] = found;
  if (one === undefined) throw failed(`no sign-in of yours is called ${said}. See xinu agent <bot>`);
  if (found.length > 1)
    throw usage(`several are called ${said}: ${found.map((a) => a.profile).join(', ')}. Name one by its id`);
  return one;
}

/** Which of the owner's agents a bot works with, and with `change` another one, or how sparing it is (R-736). */
export async function agent(
  client: Client,
  out: Output,
  bot: string,
  change?: string,
  op?: string,
): Promise<void> {
  const { agents, agent: now } = await client.get<ModelPickerAnswer>(
    `/models/picker?scope=bot&id=${encodeURIComponent(bot)}`,
  );
  if (change === undefined) {
    out.put({ agent: now ?? null }, now?.words ?? 'Nothing is known of this bot.');
    for (const a of agents) out.put({ choice: a }, line(a));
    return;
  }
  const word = Object.hasOwn(WORDS, change) ? WORDS[change] : undefined;
  const body = word ?? { only: { profile: named(agents, change).profile } };
  const done = await client.change<ModelAgentAnswer>('/models/agent', { bot, ...body }, op);
  out.put(done, done.agent.words);
}
