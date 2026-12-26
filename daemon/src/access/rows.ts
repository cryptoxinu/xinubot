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

/**
 * The present manifest. A lane that registers an operation or installs a namespace adds its row here, with its sentence
 * in `words.ts`, and writes the file with `pnpm manifest:write`. An operation that becomes wider, or takes on a new
 * target, gets a new `rowId`: its old one stays in the manifests that were shipped, and is never used for anything else.
 */
const ON: OnRow[] = [
  op('talk.ask', 'ask_owner.ask', 'internal_write', 'L07'),
  op('talk.card_model', 'send_card.model', 'internal_write', 'L40'),
  op('talk.card_text', 'send_card.text', 'internal_write', 'L07'),
  op('talk.card_file', 'send_card.file', 'internal_write', 'L07'),
  op('talk.card_progress', 'send_card.progress', 'internal_write', 'L07'),
  op('talk.card_table', 'send_card.table', 'internal_write', 'L07'),
  op('talk.card_digest', 'send_card.digest', 'internal_write', 'L07'),
  op('talk.view', 'send_card.view', 'internal_write', 'L90a'),
  op('talk.view_page', 'send_card.page', 'internal_write', 'L90a'),
  op('talk.view_change', 'send_card.change', 'internal_write', 'L90a'),
  op('talk.view_help', 'send_card.help', 'read', 'L90a'),
  op('talk.draft', 'draft_message.draft', 'internal_write', 'L13a'),
  op('tools.search', 'tool_search.search', 'read', 'L05'),
  op('tools.call', 'tool_call.call', 'by_call', 'L05'),
  op('files.read', 'files.read', 'by_call', 'L07'),
  op('files.list', 'files.list', 'by_call', 'L07'),
  op('files.search', 'files.search', 'by_call', 'L07'),
  op('docs.read', 'doc.read', 'by_call', 'L45a'),
  op('sheets.describe', 'sheet.describe', 'by_call', 'L45a'),
  op('sheets.sample', 'sheet.sample', 'by_call', 'L45a'),
  op('sheets.query', 'sheet.query', 'by_call', 'L45a'),
  op('sheets.find', 'sheet.find', 'by_call', 'L45a'),
  op('docs.edit', 'doc.edit', 'by_call', 'L45b'),
  op('docs.create', 'doc.create', 'by_call', 'L45b'),
  op('docs.pdf', 'doc.pdf', 'by_call', 'L45b'),
  op('sheets.edit', 'sheet.edit', 'by_call', 'L45b'),
  op('sheets.create', 'sheet.create', 'by_call', 'L45b'),
  op('sheets.undo', 'sheet.undo', 'by_call', 'L45b'),
  op('files.write', 'files_write.write', 'by_call', 'L07'),
  op('files.edit', 'files_write.edit', 'by_call', 'L07'),
  op('files.move', 'files_write.move', 'by_call', 'L07'),
  op('files.trash', 'files_write.trash', 'by_call', 'L07'),
  op('shell.run', 'shell.run', 'by_call', 'L07'),
  op('web.search', 'web_search.search', 'read', 'L16'),
  op('web.x_search', 'web_search.x_search', 'read', 'L16'),
  op('web.fetch', 'web_fetch.fetch', 'read', 'L16'),
  op('mail.search', 'mail.search', 'read', 'L20a'),
  op('mail.read', 'mail.read', 'read', 'L20a'),
  op('mail.thread', 'mail.thread', 'read', 'L20a'),
  op('skills.load', 'skill.load', 'read', 'L12'),
  op('skills.teach', 'skill.teach', 'internal_write', 'L89a'),
  op('skills.list', 'skill_admin.list', 'read', 'L12'),
  op('skills.show', 'skill_admin.show', 'read', 'L12'),
  op('bots.read', 'bot_admin.read', 'read', 'L11'),
  op('bots.propose', 'bot_admin.propose_edit', 'internal_write', 'L11'),
  op('bots.export', 'bot_admin.export', 'internal_write', 'L11'),
  op('memory.search', 'memory.search', 'read', 'L12'),
  op('memory.save', 'memory.save', 'internal_write', 'L12'),
  op('memory.forget', 'memory.forget_request', 'internal_write', 'L12'),
  op('memory.chats', 'session_search.search', 'read', 'L12'),
  op('memory.chat', 'session_search.around', 'read', 'L12'),
  op('vault.catch', 'vault_catch.catch', 'internal_write', 'L80b'),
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
  op('house.find', 'house.find', 'read', 'L92a'),
  op('house.read', 'house.read', 'read', 'L92a'),
  op('house.explain', 'house.explain', 'read', 'L92a'),
  op('house.name', 'house.name', 'internal_write', 'L92a'),
  op('house.room', 'house.room', 'internal_write', 'L92a'),
  op('house.group', 'house.group', 'internal_write', 'L92a'),
  op('house.runs', 'house.runs', 'internal_write', 'L92a'),
  op('house.save', 'house.save', 'internal_write', 'L92a'),
  op('schedule.list', 'schedule.list', 'read', 'L19a'),
  op('schedule.guide', 'schedule.guide', 'read', 'L19a'),
  op('schedule.try', 'schedule.test_gate', 'read', 'L19a'),
  op('schedule.remind', 'schedule.remind', 'by_call', 'L19a'),
  op('schedule.stop', 'schedule.disable', 'internal_write', 'L19a'),
  op('schedule.start', 'schedule.run_now', 'internal_write', 'L19a'),
  op('mandate.see', 'mandate.status', 'read', 'L42c'),
  op('mandate.propose', 'mandate.propose', 'internal_write', 'L42c'),
];

const NEVER: NeverRow[] = [
  { what: 'money', rule: 'R-154' },
  // Each login, card and paper in the vault has its own choice, and full access leaves it as it is.
  { what: 'vault', rule: 'R-195' },
  // Where they go, the key and the switch are asked for at the Mac, and no tool has a way there.
  { what: 'backup', rule: 'R-546' },
  // It is made and deleted at the Mac, and the owner signs that it may start. No tool has a way there.
  { what: 'vm', rule: 'R-222' },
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
  { what: 'command_line', rule: 'R-264' },
  { what: 'always_ask', rule: 'R-154' },
];

export const PRESENT: Manifest = { id: 1, on: ON, never: NEVER };
