/**
 * The tables that have no row in a kept installation, each with its reason. A table that is not here and has none fails
 * `kept.every_table`, so whoever adds a table adds a part that fills it, or says here why not.
 */
const LATER = 'nothing writes it yet';
const PASSING = 'only for a while, and made again when it is needed';
const NO_X = 'only once the owner has connected their account on X, which no kept installation has';
export const EMPTY: Readonly<Record<string, string>> = {
  ...{ wiki_pages: LATER, wiki_sources: LATER, wiki_links: LATER, wiki_lines: LATER, wiki_nights: LATER },
  telegram_messages: 'only once the owner has connected a Telegram bot, which no kept installation has',
  ...{ x_holds: NO_X, x_post_versions: NO_X, send_series: NO_X, x_looks: NO_X },
  mac_holds: 'only once a run has held the own Mac of the bots, and until the next look into its folder',
  ...{ leases: PASSING, breakers: PASSING, cache: PASSING, vectors: PASSING },
  usage_months: 'made of what was used once its month has passed',
  house_days: 'made of the log of the house once it is old',
  house_cameras:
    'only once the owner has switched on the picture of a camera, which no driver that ships has',
  house_presence: 'only once a phone of the owner says whether it is at home',
  house_habits: 'only once the owner has done the same by hand on three days in a row',
  house_doing: 'only until it is known how an adding or a removal ended',
  run_accounts: 'made of the steps of a run once a night has taken them',
  device_deeds: 'only until the owner has said whose a new device is',
  unlock_sessions: 'only while an app of the owner is open, and a day longer',
  unlock_devices: 'only once an app was opened with a session, or a wrong PIN was typed',
  owner_pin: 'only once the owner has set a PIN, which no kept installation has',
  standing_orders: 'only once the owner has ordered a routine that sends something, in their open app',
  blocked_ways: 'only once the owner has blocked an address',
  shipped_updates: 'only after an update that has brought something to a bot',
  commit_map: 'only after a purge has rewritten `home/`',
  learn_findings: PASSING,
  sign_ins: 'how the last sign-ins with a login of the owner went, and only on the Mac where they were',
  invited_starts: 'only once an event that somebody else called has started work, and for two days',
  open_invitations: 'only once an automation looks at a calendar with an invitation that waits for an answer',
  import_parts: 'only until the report of an import is written',
  extensions: 'only once the owner has imported a plug-in, which the tests of the plug-ins do',
  task_offers: 'only once a run has compared what the sites of a taught task offer, which needs a browser',
  site_pace: 'only once a run has looked something up at a site, which needs a browser',
  skill_loads: 'which skill a run has loaded, and only the look back of the week reads it',
  plan_leaves: 'only once the owner signs a leave for a plan, which no kept installation has',
  plan_turns: 'only once a run draws on a signed plan leave, which no kept installation does',
  plan_waits:
    'only once a run the owner did not start waits for a plan sign-in that his own work holds, which needs a leave',
  task_offers: 'only once a run has looked up the places of a taught task, which needs a Chrome',
  site_pace: 'only once a run has looked at such a place, and for a week',
  vault_keys: 'only once a device of the owner has set up the vault, which is switched off',
  way_presses: 'only once the owner has pressed Undo or taken over, and it is one more line about that act',
  way_past: 'only once the owner has asked for the look at their past mail',
  vault_uses: 'only once a bot has used something of the vault, which is switched off',
  vault_asks: 'only until that device is let into the vault',
};
export const isLater = (table: string): boolean => EMPTY[table] === LATER;
