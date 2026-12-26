/**
 * The tables that have no row in a kept installation, each with its reason. A table that is not here and has none fails
 * `kept.every_table`, so whoever adds a table adds a part that fills it, or says here why not.
 */
const LATER = 'nothing writes it yet';
const PASSING = 'only for a while, and made again when it is needed';
/** It holds something that the owner would miss, so a part should fill it. */
const OWED = 'no part fills it yet';
export const EMPTY: Readonly<Record<string, string>> = {
  ...{ drafts: LATER, handoffs: LATER, entities: LATER, style_events: LATER },
  ...{ wiki_pages: LATER, wiki_sources: LATER, wiki_links: LATER, wiki_lines: LATER, wiki_nights: LATER },
  ...{ automations: LATER, occurrences: LATER, deliveries: LATER, telegram_messages: LATER },
  ...{ collections: LATER, records: LATER, record_history: LATER },
  ...{ leases: PASSING, breakers: PASSING, cache: PASSING, vectors: PASSING },
  usage_months: 'made of what was used once its month has passed',
  house_days: 'made of the log of the house once it is old',
  device_deeds: 'only until the owner has said whose a new device is',
  commit_map: 'only after a purge has rewritten `home/`',
  ...{ contacts_sent: OWED, outward_text: OWED, told_facts: OWED },
  ...{ house_names: OWED, imports: OWED, outside_files: OWED, vault_kept: OWED, vault_files: OWED },
  vault_keys: OWED,
  vault_asks: 'only until that device is let into the vault',
};
export const isLater = (table: string): boolean => EMPTY[table] === LATER;
