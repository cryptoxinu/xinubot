import { PROTECTION } from './protection/open.ts';

/**
 * The parts that the daemon starts without (R-101, R-664), and what each is for the owner. All others are core: the start
 * ends where one of them fails. One that is missing or fails has one line in Health; whatever needs it answers "Not
 * available now", and a protection never falls away with it.
 */
export const PARTS: Readonly<Record<string, string>> = {
  models: 'The models',
  'model-control': 'Which model answers',
  'claude-plan': 'Your Claude plan',
  'codex-plan': 'Your ChatGPT plan',
  'antigravity-plan': 'Your Google plan',
  'core-tools': 'The tools of your bots',
  'core-shell': 'Commands on your Mac',
  house: 'Your home',
  'health-days': 'Your numbers from Apple Health',
  tries: 'Who tried to reach your bots',
  protection: 'Warnings about imitators and harmful files',
  unlock: 'The lock on your apps',
  skills: 'What your bots learned',
  documents: 'Reading and writing documents',
  compose: 'Letters and reports',
  'file-jobs': 'Work on whole PDFs',
  meetings: 'The notes of your meetings',
  pictures: 'Reading pictures',
  trackers: 'Your trackers',
  money: 'Your money at a glance',
  capture: 'Rows from what you tell',
  'sheet-links': 'Trackers that follow a sheet',
  'task-routines': 'Work you taught your bot to repeat',
  'task-rules': 'What you said of how work is done',
  tasks: 'What you teach your bots',
  'task-lookup': 'Comparing prices and offers',
  web: 'Reading the web',
  transcripts: 'Transcribing recordings',
  browser: 'The browser of your bots',
  credentials: 'Signing in on websites',
  credentials_codes: 'Codes for signing in',
  vault_use: 'Using the logins that you keep',
  errands: 'Forms on the web',
  calls: 'Calls to businesses',
  systems: 'Systems that your bots build',
  voices: 'Drafts in your voice',
  outbound: 'Sending your drafts',
  computers: 'The computers of your bots',
  connections: 'Your connections',
  'cloud-files': 'Your files at Google and Microsoft',
  mcp: 'Connected servers',
  extensions: 'Plug-ins',
  mail: 'Your mail',
  telegram: 'Your Telegram chats',
  'apple-messages': 'Your texts in Messages',
  'apple-notes': "Your notes in Apple's Notes",
  'calendar-contacts': 'Your calendar and contacts',
  'github-notices': 'News from GitHub',
  'more-connections': 'Apps and notices',
  slack: 'Your Slack',
  x: 'Your account on X',
  lookups: 'Weather and places',
  memory: 'What your bots remember',
  wiki: 'Your wiki',
  find: 'Finding your files',
  finders: 'Noticing things for you',
  ways: 'How you do things',
  importer: 'Bringing in another bot',
  delegation: 'Work between your bots',
  backup: 'Your backups',
  export: 'Taking your data along',
  mac: 'The Mac of your bots',
  'desk-work': "Programs in the bot's own Mac",
  scheduler: 'Reminders and routines',
  triggers: 'Routines that start on news',
  answering: 'Conversations that your bots answer for you',
  houseRules: 'What your home does by itself',
  attention: 'How you are reminded',
  views: 'What your bots draw for you',
  'second-opinion': 'A second opinion',
  retention: 'Clearing out what is old',
  features: 'What is on trial',
  shipped: 'What a new version brings to your bots',
  try: 'The place to try things',
  push: 'Notices to your phone',
  checkout: 'Paying with a card that you keep',
  nodes: 'Your other Macs',
  lent: 'Lending another Mac to a bot',
};

/** Those that this start ought to have. One that is switched off is not missing. */
export const partsOf = (o: { importer?: boolean }): string[] =>
  Object.keys(PARTS).filter(
    (part) => (part !== 'importer' || o.importer === true) && (part !== 'protection' || PROTECTION.open),
  );

/**
 * Those of them that take back what a device did that was never the owner's. While one is missing nothing of its own is
 * taken back, so that is written down and done at the next start that has it, before it begins to work (R-665).
 */
export const TAKES_BACK: readonly string[] = [
  ...['model-control', 'core-tools', 'house', 'trackers', 'sheet-links', 'systems', 'connections'],
  ...['memory', 'scheduler'],
];

/** What Health says of one that this start is without. Why stands in the log. */
export const OUT = 'It is not available now. The rest works, and the next start tries it again.';
