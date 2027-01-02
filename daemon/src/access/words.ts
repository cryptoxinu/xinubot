import type { OnRow } from './manifest.ts';

const TALK = 'Ask you things and show you cards, files and progress in your chats';
const VIEWS = 'Show you tables, charts and small screens it puts together, and change them';
const TOOLS = 'Look up its own tools and skills, and use them';
const FILES = 'Read, list and search the folders you opened';
const DOCUMENTS =
  'Read documents and tables you send, or that lie in those folders or in the cloud storage you connected, and work out figures from them';
const PICTURES = 'Look at pictures and scanned pages you send or that lie in those folders';
const MAKES = 'Make and change pictures with an image model when you ask for one, with your own key';
const PAPERS =
  'Change documents and tables in the folders you opened for writing, and make new ones there. Undo brings the earlier version back';
const PAGES =
  'Take pages out of PDFs, put them together, make scans searchable and compare two versions. Your own files stay as they are, and a result is checked before you get it';
const COMPOSE =
  'Write letters, reports and contracts for you in versions, with the source of each value, and save a finished one in the folders you opened for writing. A document of yours becomes a template only after your yes. It replaces no file and signs nothing';
const ONLINE =
  'Change sheets online that only you can open, and put changed copies beside other files there, in the accounts where you let bots edit. Rows that go or change places in a sheet ask you each time. Undo takes the change of a sheet back where that is sure';
const CHANGE =
  'Write and change files in the folders you opened for writing, also scripts, a Makefile or a package.json. Undo brings the earlier version back';
const MOVE =
  'Rename and move your files there, and put them into the Trash: up to 20 at once and 100 a day in all. Undo brings them back';
const WEB = 'Search the web and read pages';
const PLACES =
  'Look at the places of a task you taught it and compare what they show. It books and pays nothing there';
const SOUND =
  'Write down what is said in recordings you send or that lie in those folders. That happens on your Mac';
const BROWSE =
  'Open pages in a browser of its own, read them, and save documents from them into the workspace of the task';
const LOOKUPS =
  'Look up the weather, and places with their opening hours, at free public services. Their switches are under Connections';
const NUMBERS =
  'Tell you your steps, sleep, resting pulse and training from Apple Health, once you have switched them on yourself. Only a model on your own host may read them';
const ON_X = 'Read your posts on X, the answers to them and a conversation there, for what X charges you';
const MAIL = 'Search and read the mail of the accounts you connected';
const TELEGRAM =
  'Read and search the private chats of the Telegram bot you connected, and keep a file from them for the task';
const TEXTS = 'Search and read your texts in Messages on the Mac on which Xinu Bot lives';
const NOTES = "Search and read the notes in Apple's Notes on the Mac you connected";
const MEETINGS =
  'Take notes of a meeting on your Mac when you ask, with a sign in its menu bar for as long as it listens, read what was said, and keep a summary of it';
const SLACK = 'Read and search the Slack conversations you opened to your bots';
const CALENDAR = 'Look at your calendars and find free time';
const EVENTS =
  'Make, change and delete single events in calendars that only you can see. What others can see or are told of still asks, and so do whole series and what cannot be undone';
const PEOPLE =
  'Look up people in your address books, and ask you who somebody is or whether two are one person';
const FIND =
  'Look for a file of yours by its name and its facts, in your chats, the folders you opened and the accounts you connected. It opens none before you choose one';
const MAIL_ORDER = 'Label your mail and put it into the archive. It deletes no mail';
const MAIL_TRASH =
  'Move mail of yours to the Trash of its mailbox, up to 100 a day with what goes to the Trash elsewhere. Undo puts it back until your mail service empties the Trash';
const MEMORY = 'Remember things for you, and look up what it knows and your earlier chats';
const WIKI = 'Read the wiki that it keeps of your people, matters and subjects, and where each line is from';
const WIKI_ORDERS =
  'Start a page of that wiki when you say so, and add to it what you name. It writes no line there by itself';
const TRACKERS =
  'Keep tables for you, such as people, trips or payments, and fill, change and correct their rows. One follows a sheet of yours when you say so. A value that you wrote changes only with your yes, and Undo takes a change back';
const FORMS = 'Read a web form that you name, and put one sheet with every line of it before you';
const SENDS_FORM = 'Filling in and sending a web form. You sign one sheet for each form';
const OWN_MAC_ACTS =
  'Sending, paying, deleting for good, signing in or agreeing to something in a program of its own Mac, and using Terminal, System Settings or its passwords there. Everything else there it does without asking';
const CALLS =
  'Put one sheet for a call to a business before you, and tell you what came of it. Nothing is dialled without your signature on it';
const SHARED_PAGE = 'Clicking or typing in the page that you share from your own Chrome';
const OWN_MAC_HANDS =
  'Look at the programs in the Mac of its own, and bring files into and out of the folder Xinu there';
const OWN_MAC_WORK =
  'Work in its own Mac, which holds nothing of yours: run programs, build things, try out what others wrote and start Codex on your plan while you are there';
const OTHER_MAC =
  'Work in the one program, the screen or the folder of another Mac of yours that you have lent it for that work';
const OTHER_MAC_ACTS =
  'Using another Mac of yours: one sheet for each work, and then again whatever sends, pays, deletes for good, signs in or agrees to something there';
const ANSWERING =
  'Put one sheet before you to answer one conversation for you until it is done, tell you of it, and stop. Nothing is answered without your signature on it';
const HOME = 'See how things are at home, and keep the names, rooms and scenes you say';
const HOME_LOOK =
  'Look through a camera whose picture you have switched on, when you ask for it or a routine of yours names it';
const HOME_RULE =
  'Write a routine for your home and put it before you. It stays off until you turn it on yourself';
const HOME_PLACE =
  'Keep the town you name as the place of your home, for sunrise and sunset. A routine you turned on that goes by the sun follows it at once';
/**
 * Full access leaves these to the mode of the bot, which can let them go. A press on a site is none of them: whatever a
 * tab shows is text from outside, and after that no mode answers.
 */
const BY_MODE =
  'A bot whose own mode is to work without asking does this unasked while you are there. Once it has read something from outside it asks before what you did not order';
/** The classes `open` and `safer` of `house/classes.ts`. What is `guarded` there stands under `house_guarded`. */
const ACTS = `Setting lamps, blinds, scenes and other things at home, also a thermostat within its limits, and locking doors, closing garage doors, gates and valves, arming alarms and switching off what heats. ${BY_MODE}`;
/** What the owner's word for the task covers, also after text from outside (`policy/errand.ts`). */
const LOOKING_UP = 'looking something up on a site where you told it to look or signed in for it';
const CONNECTIONS = 'See which services are connected, and offer to connect one that you name';
const TOGETHER =
  'Ask your other bots, share work with them and keep a list of tasks. Telling one something sensitive it does not know still asks';
const BOTS =
  'Read and export your bots, suggest changes to them, and give one the picture that you sent for it';
const PLANS = 'Remind you, show you what is planned, and start or stop work that you allowed';
const FINDS =
  'See what it noticed by itself in your mail and calendars, and prepare or close it when you ask';
const SYSTEMS =
  'Build and test code for work that repeats, run it on paper, and pause it, go back a version or remove it';
const SHEETS = 'See what you signed for it to do alone, and suggest changes that you then sign';
const PLANNING = 'Planning new work that begins by itself, except a reminder or a check that costs nothing';

/**
 * What the sheet says of each row, by its `rowId`. A row of a manifest that was shipped keeps its sentence for good.
 * Rows with one sentence are shown once.
 */
const ROWS: Readonly<Record<string, string>> = {
  'talk.ask': TALK,
  'talk.screen_help': TALK,
  'talk.ask_secret': 'Ask you for something secret in a form, which goes into your vault and not to the bot',
  'talk.card_model': TALK,
  'talk.card_text': TALK,
  'talk.card_file': TALK,
  'talk.card_progress': TALK,
  'talk.card_table': TALK,
  'talk.card_trip': TALK,
  'talk.card_digest': TALK,
  'talk.view': VIEWS,
  'talk.view_page': VIEWS,
  'talk.view_change': VIEWS,
  'talk.view_help': VIEWS,
  'talk.draft': 'Write mails and messages for you as drafts, the way you write. Drafting sends nothing',
  'talk.conversation': 'Read the one conversation that you tapped to have it answered',
  'tools.search': TOOLS,
  'tools.call': TOOLS,
  'tools.wishes': 'Look up what you asked for that it cannot do yet',
  'skills.load': TOOLS,
  'skills.teach':
    'Keep the tasks and rules you teach it in a chat, and change them or take them back when you say so',
  'skills.close': 'Note a step of a task you taught it that it could not do, with the reason, and tell you',
  'lookup.open': PLACES,
  'lookup.search': PLACES,
  'lookup.read': PLACES,
  'lookup.close': PLACES,
  'lookup.compare': PLACES,
  'skills.list': TOOLS,
  'skills.show': TOOLS,
  'skills.learned': TOOLS,
  'skills.propose':
    'Show you a better way to do something it does for you, which it keeps only when you say so',
  'skills.learn':
    'Offer to look back once a week at what it could do better. Your yes turns that on, for the sum shown there',
  'plug_ins.add': 'Look at a plug-in from a link and put it before you. Only you install it and turn it on',
  'files.read': FILES,
  'files.list': FILES,
  'files.search': FILES,
  'docs.read': DOCUMENTS,
  'sheets.describe': DOCUMENTS,
  'sheets.sample': DOCUMENTS,
  'sheets.query': DOCUMENTS,
  'sheets.find': DOCUMENTS,
  'pictures.look': PICTURES,
  'files.transcript': SOUND,
  'pictures.make': MAKES,
  'pictures.change': MAKES,
  'docs.edit_online': ONLINE,
  'docs.create': PAPERS,
  'docs.pdf': PAPERS,
  'sheets.edit_online': ONLINE,
  'sheets.create': PAPERS,
  'sheets.undo_online': ONLINE,
  'filejobs.start': PAGES,
  'filejobs.status': PAGES,
  'filejobs.cancel': PAGES,
  'filejobs.save': PAPERS,
  'compose.start': COMPOSE,
  'compose.write': COMPOSE,
  'compose.set_field': COMPOSE,
  'compose.render': COMPOSE,
  'compose.versions': COMPOSE,
  'compose.compare': COMPOSE,
  'compose.restore': COMPOSE,
  'compose.deliver': COMPOSE,
  'compose.propose_template': COMPOSE,
  'compose.returned': COMPOSE,
  'files.write': CHANGE,
  'files.edit': CHANGE,
  'files.move': MOVE,
  'files.trash': MOVE,
  'shell.run': 'Run commands in a closed workspace of its own. A package it has not used before still asks',
  'web.search': WEB,
  'web.x_search': WEB,
  'web.fetch': WEB,
  'web.check': WEB,
  'web.feeds': WEB,
  'web.transcript': WEB,
  'browse.open': BROWSE,
  'browse.read': BROWSE,
  'browse.picture': BROWSE,
  'browse.save': BROWSE,
  'browse.close': BROWSE,
  'browse.sites': BROWSE,
  'weather.forecast': LOOKUPS,
  'places.find': LOOKUPS,
  'health.read': NUMBERS,
  'mail.search': MAIL,
  'find.search': FIND,
  'find.hand_over': FIND,
  'mail.read': MAIL,
  'mail.thread': MAIL,
  'telegram.chats': TELEGRAM,
  'telegram.history': TELEGRAM,
  'telegram.search': TELEGRAM,
  'telegram.save': TELEGRAM,
  'texts.chats': TEXTS,
  'texts.search': TEXTS,
  'texts.history': TEXTS,
  'notes.find': NOTES,
  'notes.get': NOTES,
  'notes.folders': NOTES,
  'notes.choose': 'Ask you to sign which folders in Notes your bots may read',
  'notes.hand_over': 'Hand you a text that you save in Notes yourself',
  'meetings.list': MEETINGS,
  'meetings.read': MEETINGS,
  'meetings.start': MEETINGS,
  'meetings.stop': MEETINGS,
  'meetings.write_up': MEETINGS,
  'slack.channels': SLACK,
  'slack.history': SLACK,
  'slack.thread': SLACK,
  'slack.search': SLACK,
  'calendar.list': CALENDAR,
  'calendar.free_time': CALENDAR,
  'calendar.create': EVENTS,
  'calendar.update': EVENTS,
  'calendar.delete': EVENTS,
  'contacts.search': PEOPLE,
  'contacts.get': PEOPLE,
  'contacts.suggest': PEOPLE,
  'contacts.same': PEOPLE,
  'mail.label': MAIL_ORDER,
  'mail.archive': MAIL_ORDER,
  'mail.trash': MAIL_TRASH,
  'bots.read': BOTS,
  'bots.propose': BOTS,
  'bots.picture': BOTS,
  'bots.export': BOTS,
  'bots.take_task': BOTS,
  'bots.bring_over':
    'Turn the text of an old bot that you put into the chat into a draft, which makes no bot by itself',
  'bots.design': 'Note what you say about a bot that you want, and ask you what is missing',
  'memory.search': MEMORY,
  'memory.save': MEMORY,
  'memory.forget': MEMORY,
  'memory.risk': MEMORY,
  'memory.chats': MEMORY,
  'memory.chat': MEMORY,
  'wiki.index': WIKI,
  'wiki.page': WIKI,
  'wiki.source': WIKI,
  'wiki.start': WIKI_ORDERS,
  'wiki.name': WIKI_ORDERS,
  'wiki.add': WIKI_ORDERS,
  'vault.catch':
    'Put a password or code that you wrote in a chat into your vault, and take it out of the chat',
  'vault.find': 'See the names of what is in your vault, never a value',
  'vault.show': 'Put a line in the chat that opens something in your vault on your own device',
  'connections.state': CONNECTIONS,
  'connections.offer': CONNECTIONS,
  'bots.ask': TOGETHER,
  'work.spawn': TOGETHER,
  'work.check': TOGETHER,
  'work.message': TOGETHER,
  'work.stop': TOGETHER,
  'tasks.list': TOGETHER,
  'tasks.create': TOGETHER,
  'tasks.update': TOGETHER,
  'tasks.hand_on': TOGETHER,
  'trackers.list': TRACKERS,
  'trackers.query': TRACKERS,
  'trackers.upsert': TRACKERS,
  'trackers.remove': TRACKERS,
  'trackers.define': TRACKERS,
  'trackers.fill': TRACKERS,
  'trackers.aim': TRACKERS,
  'errands.open': FORMS,
  'errands.plan': FORMS,
  'errands.ask': FORMS,
  'errands.status': FORMS,
  'errands.close': FORMS,
  'errands.listen': 'Read what a support desk answers in a chat that you signed for',
  'calls.propose': CALLS,
  'calls.status': CALLS,
  'computer.see': OWN_MAC_HANDS,
  'computer.programs': OWN_MAC_HANDS,
  'computer.files': OWN_MAC_HANDS,
  'computer.stop': OWN_MAC_HANDS,
  'chrome.read':
    'Read the one page that you share from your own Chrome with a click, for at most ten minutes',
  ...Object.fromEntries(
    ['open', 'run', 'look', 'stop', 'give', 'take', 'skill', 'agent'].map((x) => [
      `ownmac.${x}`,
      OWN_MAC_WORK,
    ]),
  ),
  'other_mac.macs': OTHER_MAC,
  'other_mac.see': OTHER_MAC,
  'other_mac.programs': OTHER_MAC,
  'other_mac.run': OTHER_MAC,
  'other_mac.job': OTHER_MAC,
  'other_mac.stop': OTHER_MAC,
  'answers.start': ANSWERING,
  'answers.status': ANSWERING,
  'answers.stop': ANSWERING,
  'answers.done': ANSWERING,
  'trackers.link': TRACKERS,
  'trackers.unlink': TRACKERS,
  'house.find': HOME,
  'house.read': HOME,
  'house.explain': HOME,
  'house.look': HOME_LOOK,
  'house.name': HOME,
  'house.room': HOME,
  'house.group': HOME,
  'house.runs': HOME,
  'house.save': HOME,
  'house.rule': HOME_RULE,
  'house.place': HOME_PLACE,
  'schedule.list': PLANS,
  'schedule.guide': PLANS,
  'schedule.try': PLANS,
  'schedule.remind': PLANS,
  'schedule.stop': PLANS,
  'schedule.start': PLANS,
  'schedule.alarm_kind': PLANS,
  ...{ 'finds.list': FINDS, 'finds.why': FINDS, 'finds.act': FINDS },
  'systems.list': SYSTEMS,
  'systems.status': SYSTEMS,
  'systems.logs': SYSTEMS,
  'systems.checkout': SYSTEMS,
  'systems.guide': SYSTEMS,
  'systems.try': SYSTEMS,
  'systems.run_step': SYSTEMS,
  'systems.pause': SYSTEMS,
  'systems.rollback': SYSTEMS,
  'systems.remove': SYSTEMS,
  'x.mine': ON_X,
  'x.replies': ON_X,
  'x.conversation': ON_X,
  'x.hand_off':
    'Make a card with a button that opens a page of X, filled in, for what X lets no program do. You press there yourself',
  'mandate.see': SHEETS,
  'mandate.propose': SHEETS,
};

const NEVER: Readonly<Record<string, string>> = {
  money: 'Spending real money',
  vault:
    'Using a login, card or paper in your vault that is set to "Ask me". One that is set to "Never" stays closed',
  'vault.use':
    'Sending something out of your vault to a service, a person or a command. Each item has its own choice',
  'vault.read': 'Letting an AI model read something in your vault. Each item has its own choice',
  'buy.checkout': 'Paying with a card in your vault. Each card has its own choice and its own limits',
  backup: 'Choosing where the backups go, showing their key, or turning them off',
  vm: 'Giving the bot a Mac of its own, or setting it back',
  files: 'Opening a Mac folder you have not chosen and signed for this space',
  docs: 'Working on a file with Acrobat, Word or another app on your Mac',
  media: 'Showing a model a picture in which a password, a card number, a key or a code stands',
  house:
    'Starting the program that speaks with the things at home. It runs only where you said that you are at home',
  near: 'Starting the program that asks one thing at home for a connector. It reaches that thing alone',
  cred: 'Typing a password or code of yours into a website. You sign for each sign-in on your device',
  'apple.messages': 'Sending a text from your Messages. You sign each one',
  connect: 'Installing something new, or connecting an account',
  'mcp:*.*': `Using a tool of an outside service that you added, unless you signed that it only reads. It asks until you choose "Always" on its card. ${BY_MODE}. One that you set to "Ask each time" asks at every call. One that is "Off" stays off. A new one begins as "Off" when its name sounds like sending, posting or sharing. That is a guess by the name alone and can miss one, so look at what each does before you sign`,
  delete_for_good: 'Deleting anything for good, or changing a file so that Undo could not bring it back',
  starts_itself:
    'Writing a file that starts by itself, such as a git hook, a task of an editor, a .command file or a login item',
  other_space: 'Taking something from one space to another',
  house_guarded:
    'Unlocking doors, opening garage doors, gates and valves, switching off alarms, switching on heaters, ovens and whatever else heats, and setting a thermostat outside its limits or to any mode but off',
  'house.act': ACTS,
  'house.scene': ACTS,
  'house.describe': 'Taking on a connector that a bot wrote for a maker. You sign its exact text',
  'browser.act': `Pressing and filling in on websites, except for ${LOOKING_UP}`,
  'sign_in.sign_in': 'Signing in to a website. You do that yourself, once for each site',
  'sign_in.sign_out': 'Ending a login of yours at a website',
  'computer.open': OWN_MAC_ACTS,
  'computer.act': OWN_MAC_ACTS,
  'chrome_tab.click': SHARED_PAGE,
  'chrome_tab.type': SHARED_PAGE,
  'other_mac.lend': OTHER_MAC_ACTS,
  'other_mac.open': OTHER_MAC_ACTS,
  'other_mac.act': OTHER_MAC_ACTS,
  'errand.fill': SENDS_FORM,
  'errand.operate': SENDS_FORM,
  'errand.step': SENDS_FORM,
  'errand.submit': SENDS_FORM,
  'errand.say': 'Writing to a support desk in a chat on a website. You sign one sheet for each chat',
  outside_text: `Sending a message, or anything else with an effect outside, that you did not order, after a bot has read a web page, a mail or a file from outside. Only these go on: ${LOOKING_UP}, plain documents, moves, the Trash, labels and the archive of your mail, a few single events in calendars that only you can see, and what a permission that you signed covers also after such text`,
  earlier_copy: 'Sending again when an earlier copy may have gone',
  failed_check: 'Sending a draft that failed its check twice',
  authority: 'Giving a bot more rights, or raising a limit',
  'bot_admin.create': 'Making a new bot. You sign its page once',
  'schedule.create': PLANNING,
  'schedule.update': PLANNING,
  'schedule.enable': PLANNING,
  'system.propose': PLANNING,
  'calendar.respond': 'Answering an invitation in your name',
  'mail.leave_list': 'Asking a mailing list to take you off, where you did not order it',
  'slack.react': 'Putting a reaction on a Slack message in your name',
  'slack.delete_own': 'Taking back something you wrote in Slack',
  'x.delete_own': 'Deleting a post of yours on X',
  command_line: 'Reaching outside from a chat that the command line started',
  always_ask: 'Anything you set to "Always ask". What you set to "Never" stays blocked',
};

/** Undefined for a row that nobody has put into words, which the check refuses. */
export const wordsOfRow = (rowId: string): string | undefined => ROWS[rowId];
export const wordsOfNever = (what: string): string | undefined => NEVER[what];

const said = (words: string | undefined, name: string): string => {
  if (words === undefined) throw new Error(`no words for ${name}`);
  return words;
};
export const rowWords = (row: OnRow): string => said(wordsOfRow(row.rowId), row.rowId);
export const neverWords = (what: string): string => said(wordsOfNever(what), what);

/** What no bot does, whatever the owner answers: a block stops it, or no tool has a way there. All else of `NEVER` asks. */
const OFF: ReadonlySet<string> = new Set(
  ['money', 'backup', 'vm', 'docs', 'files', 'media', 'house', 'near', 'house_guarded'].map(neverWords),
);
/** Whether this sentence of `neverWords` tells of something that stays off, and not of something that asks. */
export const staysOff = (sentence: string): boolean => OFF.has(sentence);
