/**
 * The tables that have no row in a kept installation, each with its reason. A table that is not here and has none fails
 * `kept.every_table`, so whoever adds a table adds a part that fills it, or says here why not.
 */
const LATER = 'nothing writes it yet';
/** It holds something that the owner would miss, so a part should fill it. */
const OWED = 'no part fills it yet';
const PASSING = 'only for a while, and made again when it is needed';
export const EMPTY: Readonly<Record<string, string>> = {
  handoffs: LATER,
  ...{ wiki_pages: LATER, wiki_sources: LATER, wiki_links: LATER, wiki_lines: LATER, wiki_nights: LATER },
  telegram_messages: LATER,
  ...{ leases: PASSING, breakers: PASSING, cache: PASSING, vectors: PASSING },
  usage_months: 'made of what was used once its month has passed',
  house_days: 'made of the log of the house once it is old',
  run_accounts: 'made of the steps of a run once a night has taken them',
  device_deeds: 'only until the owner has said whose a new device is',
  shipped_updates: 'only after an update that has brought something to a bot',
  commit_map: 'only after a purge has rewritten `home/`',
  watches: OWED,
  learn_findings: PASSING,
  skill_loads: 'which skill a run has loaded, and only the look back of the week reads it',
};
export const isLater = (table: string): boolean => EMPTY[table] === LATER;
