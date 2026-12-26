/**
 * The tables that have no row in a kept installation, each with its reason. A table that is not here and has none fails
 * `kept.every_table`, so whoever adds a table adds a part that fills it, or says here why not.
 */
const LATER = 'nothing writes it yet';
const PASSING = 'only for a while, and made again when it is needed';
/** It holds something that the owner would miss, so a part should fill it. */
const OWED = 'no part fills it yet';
export const EMPTY: Readonly<Record<string, string>> = {
  handoffs: LATER,
  ...{ drafts: OWED, entities: OWED, style_events: OWED },
  ...{ wiki_pages: LATER, wiki_sources: LATER, wiki_links: LATER, wiki_lines: LATER, wiki_nights: LATER },
  telegram_messages: LATER,
  ...{ leases: PASSING, breakers: PASSING, cache: PASSING, vectors: PASSING },
  usage_months: 'made of what was used once its month has passed',
  house_days: 'made of the log of the house once it is old',
  device_deeds: 'only until the owner has said whose a new device is',
  commit_map: 'only after a purge has rewritten `home/`',
  ...{ contacts_sent: OWED, outward_text: OWED, told_facts: OWED },
  attention_rates: OWED,
  learn_findings: PASSING,
  skill_loads: 'which skill a run has loaded, and only the look back of the week reads it',
  ...{ house_names: OWED, imports: OWED, outside_files: OWED, vault_kept: OWED, vault_files: OWED },
};
export const isLater = (table: string): boolean => EMPTY[table] === LATER;
