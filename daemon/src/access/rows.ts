import { ANSWERS } from '../answering/open.ts';
import { CALLS } from '../calls/open.ts';
import { MORE } from '../connectors/more/open.ts';
import { MAC_HANDS } from '../desk/hands-open.ts';
import { WORK } from '../desk/work-open.ts';
import { FORMS } from '../errands/open.ts';
import { LENT } from '../lent/open.ts';
import type { Manifest, NeverRow, OnRow, RowEffect, RowReach } from './manifest.ts';

const op = (
  rowId: string,
  place: `${string}.${string}`,
  effect: RowEffect,
  lane: string,
  reach: RowReach = 'own',
): OnRow => {
  const [tool = '', operation = ''] = place.split('.');
  return { rowId, kind: 'operation', tool, operation, reach, effect, lane };
};

/** Of the forms on the web, whose switch turns on the tool and these together. */
export const FORM_MANIFEST: Pick<Manifest, 'on' | 'never'> = {
  on: [
    op('errands.open', 'errand.open', 'read', 'L46a'),
    op('errands.plan', 'errand.plan', 'internal_write', 'L46a'),
    op('errands.ask', 'errand.ask', 'internal_write', 'L46a'),
    op('errands.status', 'errand.status', 'read', 'L46a'),
    op('errands.close', 'errand.close', 'internal_write', 'L46a'),
    op('errands.listen', 'errand.listen', 'read', 'L46b'),
  ],
  // What is typed and sent goes by the sheet that the owner signs for that one form.
  never: ['fill', 'operate', 'step', 'submit', 'say'].map((x) => ({ what: `errand.${x}`, rule: 'R-616' })),
};
/** Of calls to businesses. The bot puts one sheet up, and nothing but a signature under it dials (R-643). */
export const CALL_MANIFEST: Pick<Manifest, 'on'> = {
  on: [
    op('calls.propose', 'call.propose', 'internal_write', 'L97'),
    op('calls.status', 'call.status', 'read', 'L97'),
  ],
};
/** Of the programs in the bot's own Mac. A step there goes by what it does, as a press on a site does (R-681). */
export const HANDS_MANIFEST: Pick<Manifest, 'on' | 'never'> = {
  on: [
    op('computer.see', 'computer.see', 'read', 'L60b'),
    op('computer.programs', 'computer.programs', 'read', 'L60b'),
    op('computer.files', 'computer.files', 'by_call', 'L60b'),
    op('computer.stop', 'computer.stop', 'read', 'L60b'),
  ],
  never: ['open', 'act'].map((x) => ({ what: `computer.${x}`, rule: 'R-681' })),
};
/** Of the one page that the owner shares from their own Chrome. A step there goes by what it does (R-721). */
export const CHROME_MANIFEST: Pick<Manifest, 'on' | 'never'> = {
  on: [op('chrome.read', 'chrome_tab.read', 'read', 'L17')],
  never: ['click', 'type'].map((x) => ({ what: `chrome_tab.${x}`, rule: 'R-721' })),
};
const { on: CHROME_ROWS, never: CHROME_NEVER } = MORE.chrome ? CHROME_MANIFEST : { on: [], never: [] };
/** Of a further Mac that is lent for one work: the owner's order for it is one sheet, and a step goes by what it does (R-730). */
export const LENT_MANIFEST: Pick<Manifest, 'on' | 'never'> = {
  on: [
    op('other_mac.macs', 'other_mac.macs', 'read', 'L30'),
    op('other_mac.see', 'other_mac.see', 'read', 'L30'),
    op('other_mac.programs', 'other_mac.programs', 'read', 'L30'),
    op('other_mac.run', 'other_mac.run', 'internal_write', 'L30'),
    op('other_mac.job', 'other_mac.job', 'by_call', 'L30'),
    op('other_mac.stop', 'other_mac.stop', 'read', 'L30'),
  ],
  never: ['lend', 'open', 'act'].map((x) => ({ what: `other_mac.${x}`, rule: 'R-730' })),
};
const { on: LENT_ROWS, never: LENT_NEVER } = LENT.open ? LENT_MANIFEST : { on: [], never: [] };
const { on: HANDS_ROWS, never: HANDS_NEVER } = MAC_HANDS.open ? HANDS_MANIFEST : { on: [], never: [] };
/** Of the work in the bot's own Mac. What opens a project to the internet, or puts something private there, asks once (R-682). */
export const WORK_MANIFEST: Pick<Manifest, 'on'> = {
  on: [
    op('ownmac.open', 'own_mac.open', 'by_call', 'L60c'),
    op('ownmac.run', 'own_mac.run', 'by_call', 'L60c'),
    op('ownmac.look', 'own_mac.look', 'read', 'L60c'),
    op('ownmac.stop', 'own_mac.stop', 'internal_write', 'L60c'),
    op('ownmac.give', 'own_mac.give', 'by_call', 'L60c'),
    op('ownmac.take', 'own_mac.take', 'internal_write', 'L60c'),
    op('ownmac.skill', 'own_mac.skill', 'by_call', 'L28b'),
    op('ownmac.agent', 'own_mac.agent', 'by_call', 'L60c'),
  ],
};
const WORK_ROWS = WORK.open ? WORK_MANIFEST.on : [];
/** Of conversations that a bot goes on answering. What goes out there goes by the sheet that the owner signs (R-731). */
export const ANSWER_MANIFEST: Pick<Manifest, 'on'> = {
  on: [
    op('answers.start', 'keep_answering.start', 'internal_write', 'L42d'),
    op('answers.status', 'keep_answering.status', 'read', 'L42d'),
    op('answers.stop', 'keep_answering.stop', 'internal_write', 'L42d'),
    op('answers.done', 'keep_answering.done', 'internal_write', 'L42d'),
  ],
};
const ANSWER_ROWS = ANSWERS.open ? ANSWER_MANIFEST.on : [];
const CALL_ROWS = CALLS.open ? CALL_MANIFEST.on : [];
const { on: FORM_ROWS, never: FORM_NEVER } = FORMS.open ? FORM_MANIFEST : { on: [], never: [] };

/**
 * The present manifest. A lane that registers an operation or installs a namespace adds its row here, with its sentence
 * in `words.ts`, and writes the file with `pnpm manifest:write`. An operation that becomes wider, or takes on a new
 * target, gets a new `rowId`: its old one stays in the manifests that were shipped, and is never used for anything else.
 */
const ON: OnRow[] = [
  op('talk.ask', 'ask_owner.ask', 'internal_write', 'L07'),
  op('talk.screen_help', 'ask_owner.screen_help', 'internal_write', 'L54'),
  op('talk.ask_secret', 'ask_secret.ask', 'internal_write', 'L81a'),
  op('talk.card_model', 'send_card.model', 'internal_write', 'L40'),
  op('talk.card_text', 'send_card.text', 'internal_write', 'L07'),
  op('talk.card_file', 'send_card.file', 'internal_write', 'L07'),
  op('talk.card_progress', 'send_card.progress', 'internal_write', 'L07'),
  op('talk.card_table', 'send_card.table', 'internal_write', 'L07'),
  op('talk.card_trip', 'send_card.trip', 'internal_write', 'L93'),
  op('talk.card_digest', 'send_card.digest', 'internal_write', 'L07'),
  op('talk.view', 'send_card.view', 'internal_write', 'L90a'),
  op('talk.view_page', 'send_card.page', 'internal_write', 'L90a'),
  op('talk.view_change', 'send_card.change', 'internal_write', 'L90a'),
  op('talk.view_help', 'send_card.help', 'read', 'L90a'),
  op('talk.draft', 'draft_message.draft', 'internal_write', 'L13a'),
  op('talk.conversation', 'draft_message.conversation', 'read', 'L13b'),
  op('tools.search', 'tool_search.search', 'read', 'L05'),
  op('tools.call', 'tool_call.call', 'by_call', 'L05'),
  op('tools.wishes', 'wish.list', 'read', 'L87'),
  op('files.read', 'files.read', 'by_call', 'L07'),
  op('files.list', 'files.list', 'by_call', 'L07'),
  op('files.search', 'files.search', 'by_call', 'L07'),
  op('docs.read', 'doc.read', 'by_call', 'L45a'),
  op('sheets.describe', 'sheet.describe', 'by_call', 'L45a'),
  op('sheets.sample', 'sheet.sample', 'by_call', 'L45a'),
  op('sheets.query', 'sheet.query', 'by_call', 'L45a'),
  op('sheets.find', 'sheet.find', 'by_call', 'L45a'),
  op('pictures.look', 'look.at', 'by_call', 'L48b'),
  op('files.transcript', 'transcript.file', 'by_call', 'W37'),
  // One that the owner did not ask for in their own words asks each time, whatever was signed (X57).
  op('pictures.make', 'picture.make', 'by_call', 'L48'),
  op('pictures.change', 'picture.change', 'by_call', 'L48'),
  op('docs.edit_online', 'doc.edit', 'by_call', 'L45b'),
  op('docs.create', 'doc.create', 'by_call', 'L45b'),
  op('docs.pdf', 'doc.pdf', 'by_call', 'L45b'),
  op('sheets.edit_online', 'sheet.edit', 'by_call', 'L45c'),
  op('sheets.create', 'sheet.create', 'by_call', 'L45b'),
  op('sheets.undo_online', 'sheet.undo', 'by_call', 'L45c'),
  op('filejobs.start', 'file_job.start', 'internal_write', 'L50a'),
  op('filejobs.status', 'file_job.status', 'read', 'L50a'),
  op('filejobs.cancel', 'file_job.cancel', 'internal_write', 'L50a'),
  op('filejobs.save', 'file_job.save', 'by_call', 'L50a'),
  op('meetings.list', 'meeting.list', 'read', 'W8'),
  op('meetings.read', 'meeting.read', 'read', 'W8'),
  op('meetings.start', 'meeting.start', 'internal_write', 'W8'),
  op('meetings.stop', 'meeting.stop', 'internal_write', 'W8'),
  op('meetings.write_up', 'meeting.write_up', 'internal_write', 'W8'),
  op('compose.start', 'document.start', 'internal_write', 'L51a'),
  op('compose.write', 'document.write', 'internal_write', 'L51a'),
  op('compose.set_field', 'document.set_field', 'internal_write', 'L51a'),
  op('compose.render', 'document.render', 'read', 'L51a'),
  op('compose.versions', 'document.versions', 'read', 'L51a'),
  op('compose.compare', 'document.compare', 'read', 'L51a'),
  op('compose.restore', 'document.restore', 'internal_write', 'L51a'),
  op('compose.deliver', 'document.deliver', 'by_call', 'L51a'),
  op('compose.propose_template', 'document.propose_template', 'internal_write', 'L51a'),
  op('compose.returned', 'document.returned', 'internal_write', 'L51b'),
  op('files.write', 'files_write.write', 'by_call', 'L07'),
  op('files.edit', 'files_write.edit', 'by_call', 'L07'),
  op('files.move', 'files_write.move', 'by_call', 'L07'),
  op('files.trash', 'files_write.trash', 'by_call', 'L07'),
  op('shell.run', 'shell.run', 'by_call', 'L07'),
  op('web.search', 'web_search.search', 'read', 'L16'),
  op('web.x_search', 'web_search.x_search', 'read', 'L16'),
  op('web.fetch', 'web_fetch.fetch', 'read', 'L16'),
  op('web.check', 'web_check.check', 'read', 'W40'),
  op('web.feeds', 'feeds.find', 'read', 'W41'),
  op('web.transcript', 'transcript.link', 'read', 'W37'),
  op('browse.open', 'browser.open', 'by_call', 'L17'),
  op('browse.read', 'browser.snapshot', 'read', 'L17'),
  op('browse.picture', 'browser.screenshot', 'read', 'L17'),
  op('browse.save', 'browser.download', 'by_call', 'L17'),
  op('browse.close', 'browser.close', 'read', 'L17'),
  op('browse.sites', 'sign_in.sites', 'read', 'AM'),
  op('weather.forecast', 'weather.forecast', 'read', 'W36'),
  op('places.find', 'places.find', 'read', 'W36'),
  // Their switch has a signature of its own, and full access turns none on (R-642).
  op('health.read', 'health_numbers.read', 'read', 'L25e'),
  op('mail.search', 'mail.search', 'read', 'L20a'),
  op('mail.read', 'mail.read', 'read', 'L20a'),
  op('mail.thread', 'mail.thread', 'read', 'L20a'),
  op('telegram.chats', 'telegram.chats', 'read', 'L37a'),
  op('telegram.history', 'telegram.history', 'read', 'L37a'),
  op('telegram.search', 'telegram.search', 'read', 'L37a'),
  op('telegram.save', 'telegram.save_attachment', 'internal_write', 'L37a'),
  op('texts.chats', 'messages.chats', 'read', 'L23'),
  op('texts.search', 'messages.search', 'read', 'L23'),
  op('texts.history', 'messages.history', 'read', 'L23'),
  op('notes.find', 'notes.find', 'read', 'L91b'),
  op('notes.get', 'notes.get', 'read', 'L91b'),
  op('notes.folders', 'notes.folders', 'read', 'L91b'),
  op('notes.choose', 'notes.choose', 'internal_write', 'L91b'),
  op('notes.hand_over', 'notes.hand_over', 'internal_write', 'L91b'),
  op('slack.channels', 'slack.channels', 'read', 'L22'),
  op('slack.history', 'slack.history', 'read', 'L22'),
  op('slack.thread', 'slack.thread', 'read', 'L22'),
  op('slack.search', 'slack.search', 'read', 'L22'),
  op('calendar.list', 'calendar.list', 'read', 'L21'),
  op('calendar.free_time', 'calendar.free_busy', 'read', 'L21'),
  op('calendar.create', 'calendar.create', 'by_call', 'L21'),
  op('calendar.update', 'calendar.update', 'by_call', 'L21'),
  op('calendar.delete', 'calendar.delete', 'by_call', 'L21'),
  op('contacts.search', 'contacts.search', 'read', 'L21'),
  op('contacts.get', 'contacts.get', 'read', 'L21'),
  op('contacts.suggest', 'contacts.set_audience_proposal', 'internal_write', 'L21'),
  op('contacts.same', 'contacts.same_person', 'internal_write', 'L21'),
  op('find.search', 'find_file.search', 'read', 'L47a'),
  op('find.hand_over', 'find_file.hand_over', 'internal_write', 'L47a'),
  op('mail.label', 'mail.label', 'external_effect', 'L20b'),
  op('mail.archive', 'mail.archive', 'external_effect', 'L20b'),
  op('mail.trash', 'mail.trash', 'external_effect', 'L20b'),
  op('skills.load', 'skill.load', 'read', 'L12'),
  op('skills.teach', 'skill.teach', 'internal_write', 'L89a'),
  op('skills.close', 'skill.close', 'internal_write', 'L89b'),
  op('lookup.open', 'lookup.open', 'read', 'L89d'),
  op('lookup.search', 'lookup.search', 'read', 'L89d'),
  op('lookup.read', 'lookup.read', 'read', 'L89d'),
  op('lookup.close', 'lookup.close', 'read', 'L89d'),
  op('lookup.compare', 'lookup.compare', 'read', 'L89d'),
  op('skills.list', 'skill_admin.list', 'read', 'L12'),
  op('skills.show', 'skill_admin.show', 'read', 'L12'),
  op('skills.learned', 'skill_admin.learned', 'read', 'L27b'),
  op('skills.propose', 'skill_admin.propose', 'internal_write', 'L12'),
  op('skills.learn', 'skill_admin.learn', 'internal_write', 'L27b'),
  op('plug_ins.add', 'plug_in.add', 'internal_write', 'L28b'),
  op('bots.read', 'bot_admin.read', 'read', 'L11'),
  op('bots.propose', 'bot_admin.propose_edit', 'internal_write', 'L11'),
  op('bots.picture', 'bot_admin.set_picture', 'internal_write', 'W48'),
  op('bots.export', 'bot_admin.export', 'internal_write', 'L11'),
  op('bots.take_task', 'bot_admin.take_task', 'internal_write', 'L89c'),
  op('bots.bring_over', 'bot_admin.bring_over', 'internal_write', 'L27b'),
  op('bots.design', 'bot_admin.design', 'internal_write', 'L27b'),
  op('memory.search', 'memory.search', 'read', 'L12'),
  op('memory.save', 'memory.save', 'internal_write', 'L12'),
  op('memory.forget', 'memory.forget_request', 'internal_write', 'L12'),
  op('memory.risk', 'memory.risk', 'internal_write', 'L42'),
  op('memory.chats', 'session_search.search', 'read', 'L12'),
  op('memory.chat', 'session_search.around', 'read', 'L12'),
  op('wiki.index', 'wiki.index', 'read', 'L38'),
  op('wiki.page', 'wiki.page', 'read', 'L38'),
  op('wiki.source', 'wiki.source', 'read', 'L38'),
  op('wiki.start', 'wiki.start', 'internal_write', 'L38b'),
  op('wiki.name', 'wiki.name', 'internal_write', 'L38b'),
  op('wiki.add', 'wiki.add', 'internal_write', 'L38b'),
  op('vault.catch', 'vault_catch.catch', 'internal_write', 'L80b'),
  op('vault.find', 'vault.find', 'read', 'L82b'),
  op('vault.show', 'vault.show', 'internal_write', 'L84a'),
  op('connections.state', 'connections.state', 'read', 'L36d'),
  op('connections.offer', 'connections.offer', 'internal_write', 'L36d'),
  op('bots.ask', 'consult_bot.consult', 'read', 'L14'),
  op('work.spawn', 'spawn_task.spawn', 'internal_write', 'L14'),
  op('work.check', 'spawn_task.check', 'read', 'L14'),
  op('work.message', 'spawn_task.message', 'internal_write', 'L14'),
  op('work.stop', 'spawn_task.stop', 'internal_write', 'L14'),
  op('tasks.list', 'task.list', 'read', 'L14'),
  op('tasks.create', 'task.create', 'internal_write', 'L14'),
  op('tasks.update', 'task.update', 'internal_write', 'L14'),
  op('tasks.hand_on', 'task.handoff', 'internal_write', 'L14'),
  op('trackers.list', 'tracker.list', 'read', 'L24'),
  op('trackers.query', 'tracker.query', 'read', 'L24'),
  op('trackers.upsert', 'tracker.upsert', 'internal_write', 'L24'),
  op('trackers.remove', 'tracker.remove', 'internal_write', 'L24'),
  op('trackers.define', 'tracker.define', 'internal_write', 'L24'),
  op('trackers.fill', 'tracker.fill', 'internal_write', 'L24'),
  op('trackers.aim', 'tracker.aim', 'internal_write', 'L24'),
  ...FORM_ROWS,
  ...CALL_ROWS,
  ...HANDS_ROWS,
  ...CHROME_ROWS,
  ...LENT_ROWS,
  ...WORK_ROWS,
  ...ANSWER_ROWS,
  op('trackers.link', 'tracker.link', 'internal_write', 'L94'),
  op('trackers.unlink', 'tracker.unlink', 'internal_write', 'L94'),
  op('house.find', 'house.find', 'read', 'L92a'),
  op('house.read', 'house.read', 'read', 'L92a'),
  op('house.explain', 'house.explain', 'read', 'L92a'),
  // Only of a camera that the owner has signed for, on their order or for a routine that names it (R-726).
  op('house.look', 'house.look', 'by_call', 'L92k'),
  op('house.name', 'house.name', 'internal_write', 'L92a'),
  op('house.room', 'house.room', 'internal_write', 'L92a'),
  op('house.group', 'house.group', 'internal_write', 'L92a'),
  op('house.runs', 'house.runs', 'internal_write', 'L92a'),
  op('house.save', 'house.save', 'internal_write', 'L92a'),
  // It writes a card and starts nothing: a rule for the home runs only after the owner's own tap (R-479).
  op('house.rule', 'house.rule', 'internal_write', 'L92b'),
  // A town that the owner has said in that chat, and never where somebody is (R-480).
  op('house.place', 'house.place', 'internal_write', 'L92b'),
  op('schedule.list', 'schedule.list', 'read', 'L19a'),
  op('schedule.guide', 'schedule.guide', 'read', 'L19a'),
  op('schedule.try', 'schedule.test_gate', 'read', 'L19a'),
  op('schedule.remind', 'schedule.remind', 'by_call', 'L19a'),
  op('schedule.stop', 'schedule.disable', 'internal_write', 'L19a'),
  op('schedule.start', 'schedule.run_now', 'internal_write', 'L19a'),
  op('schedule.alarm_kind', 'schedule.alarm_kind', 'internal_write', 'L25d'),
  op('finds.list', 'finds.list', 'read', 'L91b'),
  op('finds.why', 'finds.why', 'read', 'L91b'),
  op('finds.act', 'finds.act', 'internal_write', 'L91b'),
  op('systems.list', 'system.list', 'read', 'L41a'),
  op('systems.status', 'system.status', 'read', 'L41a'),
  op('systems.logs', 'system.logs', 'read', 'L41a'),
  op('systems.checkout', 'system.checkout', 'read', 'L41a'),
  op('systems.guide', 'system.guide', 'read', 'L41a'),
  op('systems.try', 'system.try', 'internal_write', 'L41a'),
  op('systems.run_step', 'system.run_step', 'internal_write', 'L41a'),
  op('systems.pause', 'system.pause', 'internal_write', 'L41a'),
  op('systems.rollback', 'system.rollback', 'internal_write', 'L41a'),
  op('systems.remove', 'system.remove', 'internal_write', 'L41a'),
  op('x.mine', 'x.mine', 'read', 'L44'),
  op('x.replies', 'x.replies', 'read', 'L44'),
  op('x.conversation', 'x.conversation', 'read', 'L44'),
  op('x.hand_off', 'x.hand_off', 'internal_write', 'L44'),
  op('mandate.see', 'mandate.status', 'read', 'L42c'),
  op('mandate.propose', 'mandate.propose', 'internal_write', 'L42c'),
];

const NEVER: NeverRow[] = [
  { what: 'money', rule: 'R-154' },
  // Each login, card and paper in the vault has its own choice, and full access leaves it as it is.
  { what: 'vault', rule: 'R-195' },
  { what: 'vault.use', rule: 'R-195' },
  { what: 'vault.read', rule: 'R-195' },
  // A card pays by its own choice and its own limit, and by nothing else.
  { what: 'buy.checkout', rule: 'R-706' },
  // Where they go, the key and the switch are asked for at the Mac, and no tool has a way there.
  { what: 'backup', rule: 'R-546' },
  // It is made and deleted at the Mac, and the owner signs that it may start. No tool has a way there.
  { what: 'vm', rule: 'R-222' },
  // The worker for files. It has no switch, needs no right and opens no app: what a bot may ask of it are its tools.
  { what: 'docs', rule: 'R-192' },
  // Only the owner can choose a folder on the Mac and sign for it in this space.
  { what: 'files', rule: 'R-723' },
  // It makes the copies that models see. It has no switch and needs no right, and what it holds back stays back.
  { what: 'media', rule: 'R-319' },
  // The house has rows of its own above. This is the program behind them, which only the owner's house starts.
  { what: 'house', rule: 'R-462' },
  // One program for one thing at home and its one port. Only a connector that the owner has signed has one started.
  { what: 'near', rule: 'R-631' },
  // The owner signs for each login at the sheet. It has no switch, and full access gives out none.
  { what: 'cred', rule: 'R-619' },
  // It reads and sends the texts of the Mac. Its switch is at the Mac, and each text is signed by itself.
  { what: 'apple.messages', rule: 'R-668' },
  { what: 'connect', rule: 'R-154' },
  // The tools of outside services: each has its own setting, which the owner signs with the service.
  { what: 'mcp:*.*', rule: 'R-539' },
  { what: 'delete_for_good', rule: 'R-154' },
  { what: 'starts_itself', rule: 'R-535' },
  { what: 'other_space', rule: 'R-154' },
  { what: 'house_guarded', rule: 'R-477' },
  // They go by the mode of the bot. A lane of the house moves them to `on` once they state whose the parts are.
  { what: 'house.act', rule: 'R-477' },
  { what: 'house.scene', rule: 'R-477' },
  // Its exact text is signed each time, for a key of the owner goes where it says.
  { what: 'house.describe', rule: 'R-468' },
  // Looking something up goes on the owner's word for the task, and everything else as the mode of the bot says.
  { what: 'browser.act', rule: 'R-540' },
  { what: 'sign_in.sign_in', rule: 'R-154' },
  { what: 'sign_in.sign_out', rule: 'R-713' },
  ...FORM_NEVER,
  ...HANDS_NEVER,
  ...CHROME_NEVER,
  ...LENT_NEVER,
  { what: 'outside_text', rule: 'R-163' },
  { what: 'earlier_copy', rule: 'R-154' },
  { what: 'failed_check', rule: 'R-154' },
  { what: 'authority', rule: 'R-154' },
  // The signature on the page of a new bot is what makes it, and what gives it its rights (R-265).
  { what: 'bot_admin.create', rule: 'R-154' },
  // What begins by itself and is not free is signed as one version of it, or under a sheet of its own.
  { what: 'schedule.create', rule: 'R-154' },
  { what: 'schedule.update', rule: 'R-154' },
  { what: 'schedule.enable', rule: 'R-154' },
  { what: 'system.propose', rule: 'R-154' },
  // Text of an invitation asks for an answer, so each one is the owner's own word.
  { what: 'calendar.respond', rule: 'R-154' },
  // Text of a mail asks for this too, so it takes the owner's own order or their tap.
  { what: 'mail.leave_list', rule: 'R-632' },
  // Others see both, and text of a message can ask for them.
  { what: 'slack.react', rule: 'R-154' },
  { what: 'slack.delete_own', rule: 'R-154' },
  // Others may have seen it, and nothing brings it back.
  { what: 'x.delete_own', rule: 'R-154' },
  { what: 'command_line', rule: 'R-264' },
  { what: 'always_ask', rule: 'R-154' },
];

export const PRESENT: Manifest = { id: 1, on: ON, never: NEVER };
