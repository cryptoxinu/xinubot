/**
 * The tables that have no row in a kept installation, each with its reason. A table that is not here and has none fails
 * `kept.every_table`, so whoever adds a table adds a part that fills it, or says here why not.
 */
const LATER = 'nothing writes it yet';
export const EMPTY: Readonly<Record<string, string>> = {
  ...{ drafts: LATER, handoffs: LATER, entities: LATER, style_events: LATER },
  ...{ wiki_pages: LATER, wiki_sources: LATER, wiki_links: LATER, wiki_lines: LATER, wiki_nights: LATER },
  ...{ automations: LATER, occurrences: LATER, deliveries: LATER },
  ...{ collections: LATER, records: LATER, record_history: LATER },
};
export const isLater = (table: string): boolean => EMPTY[table] === LATER;
