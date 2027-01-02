/**
 * The tables that have no row in a kept installation, each with its reason. A table that is not here and has none fails
 * `kept.every_table`, so whoever adds a table adds a part that fills it, or says here why not.
 */
const LATER = 'nothing writes it yet';
const OF_HEALTH = 'off until the owner switches it on, and in no copy of an installation';
const PASSING = 'only for a while, and made again when it is needed';
const NO_X = 'only once the owner has connected their account on X, which no kept installation has';
export const EMPTY: Readonly<Record<string, string>> = {
  telegram_messages: 'only once the owner has connected a Telegram bot, which no kept installation has',
  ...{ x_holds: NO_X, x_post_versions: NO_X, send_series: NO_X, x_looks: NO_X },
  mac_holds: 'only once a run has held the own Mac of the bots, and until the next look into its folder',
  ...{ leases: PASSING, breakers: PASSING, cache: PASSING, vectors: PASSING },
  usage_months: 'made of what was used once its month has passed',
  house_days: 'made of the log of the house once it is old',
  work_behind: 'only once code has written what a run changed in a tracker into its sheet, and for some days',
  house_cameras:
    'only once the owner has switched on the picture of a camera, which no driver that ships has',
  house_presence: 'only once a phone of the owner says whether it is at home',
  house_homes: 'only once a further Mac stands in another house of the owner',
  house_whereabouts: 'only once a phone of the owner says in which of them it is',
  house_waiting: 'only while such a Mac is away and the owner has asked something of it',
  house_habits: 'only once the owner has done the same by hand on three days in a row',
  house_doing: 'only until it is known how an adding or a removal ended',
  run_accounts: 'made of the steps of a run once a night has taken them',
  ...{ health_days: OF_HEALTH, health_runs: OF_HEALTH },
  device_deeds: 'only until the owner has said whose a new device is',
  unlock_sessions: 'only while an app of the owner is open, and a day longer',
  unlock_devices: 'only once an app was opened with a session, or a wrong PIN was typed',
  owner_pin: 'only once the owner has set a PIN, which no kept installation has',
  noted_tries: 'only once somebody tried, and with the switch of the marks on',
  standing_orders: 'only once the owner has ordered a routine that sends something, in their open app',
  text_orders: 'only once the owner has ordered a text in their open app, which is switched off',
  blocked_ways: 'only once the owner has blocked an address',
  shipped_updates: 'only after an update that has brought something to a bot',
  commit_map: 'only after a purge has rewritten `home/`',
  learn_findings: PASSING,
  apple_lists: 'only after a Mac shares selected lists',
  finds: 'only once something was noticed in a mailbox or a calendar, which no kept installation has',
  find_history: 'what became of what was noticed',
  sign_ins: 'how the last sign-ins with a login of the owner went, and only on the Mac where they were',
  invited_starts: 'only once an event that somebody else called has started work, and for two days',
  open_invitations: 'only once an automation looks at a calendar with an invitation that waits for an answer',
  import_parts: 'only until the report of an import is written',
  extensions: 'only once the owner has imported a plug-in, which the tests of the plug-ins do',
  skill_loads: 'which skill a run has loaded, and only the look back of the week reads it',
  plan_leaves: 'only once the owner signs a leave for a plan, which no kept installation has',
  plan_turns: 'only once a run draws on a signed plan leave, which no kept installation does',
  call_lines_now: 'only while a call goes on',
  ...{ call_ins: 'only once somebody has called', call_promises: 'only once somebody has called' },
  plan_waits:
    'only once a run the owner did not start waits for a plan sign-in that his own work holds, which needs a leave',
  task_offers: 'only once a run has looked up the places of a taught task, which needs a Chrome',
  site_pace: 'only once a run has looked at such a place, and for a week',
  desk_projects: 'only once a bot has worked in its own Mac, which is switched off',
  desk_jobs: 'only once a bot has worked in its own Mac, which is switched off',
  vault_keys: 'only once a device of the owner has set up the vault, which is switched off',
  way_presses: 'only once the owner has pressed Undo or taken over, and it is one more line about that act',
  way_past: 'only once the owner has asked for the look at their past mail',
  vault_uses: 'only once a bot has used something of the vault, which is switched off',
  purchases: 'only once a bot has paid with a card of the vault, which is switched off',
  vault_asks: 'only until that device is let into the vault',
};
export const isLater = (table: string): boolean => EMPTY[table] === LATER;
