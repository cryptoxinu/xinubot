import type { JsonObject } from '@xinu/proto';
import { requiresProof } from './closed-app.ts';
import type { Case } from './case.ts';
import { changesCalendar, isOfFew } from './calendar-limits.ts';
import { mcpServer } from './settings.ts';
import type { ProposedAction } from './types.ts';

/** The tools that change files in the folders which the owner opened, all by the same rules (R-535). */
const FILE_TOOLS: ReadonlySet<string> = new Set(['files_write', 'sheet', 'doc']);
export const changesFiles = ({ tool }: { tool: string }): boolean => FILE_TOOLS.has(tool);

type Call = Pick<ProposedAction, 'tool' | 'operation' | 'effect' | 'reach'>;
interface Item {
  /** The rule id is `free.<item>`. */
  item: string;
  /** What must hold beside the store being the owner's own. */
  holds?: (a: ProposedAction) => boolean;
  /** What must hold of the moment and of what was done before it. Only then nobody is asked. */
  now?: (c: Case) => boolean;
}

const isEmpty = (v: unknown): boolean =>
  v === undefined || v === null || (Array.isArray(v) && v.length === 0);
/** An event that names anybody else tells them of it. */
const namesNobody = ({ target }: { target: JsonObject }): boolean =>
  isEmpty(target['attendees']) && isEmpty(target['invitees']);
/** The change can be taken back whole. */
const comesBack = (a: ProposedAction): boolean => a.keepsEarlier === true && namesNobody(a);
/** The owner is there, or has signed a sheet that names the place, and it is one of the few that go unasked (R-608). */
const isOneOfFew = (c: Case): boolean => (c.run.attended || c.run.mandate !== undefined) && isOfFew(c);
const EVENT: Item = { item: 'event', holds: comesBack, now: isOneOfFew };
/**
 * With the lock on, an event goes only on the owner's order, which a model reads: they can have told no more than what
 * somebody wrote (R-608, point 12). Work of a mandate goes by the sheet that they signed, as before (R-703, point 7). The row
 * stays, so that it is still read who sees the calendar.
 */
const GONE_EVENT: Item = {
  ...EVENT,
  now: (c) => (c.run.mandate !== undefined || !requiresProof(c.t)) && isOneOfFew(c),
};
/** A file at a service, by an account that the owner has let edit. The tool names it only then. */
const isOnline = ({ target }: ProposedAction): boolean => target['online'] === true;
/** The folder is one that the owner signed for writing: the tool names it only then, and refuses any other place. */
const keepsInFolder = (a: ProposedAction): boolean => keepsPlain(a) && a.subject?.kind === 'folder';
const keepsPlain = (a: ProposedAction): boolean => a.keepsEarlier === true && a.plain === true;

/**
 * What needs no approval on day one (R-155), of the effects that go to a store: adding to the owner's own, where it can be
 * taken back. The one place where `reach`, `keepsEarlier` and `store` count. A connector lane adds its row here, and
 * registers with `registerStoreAccess` how it is read who has access.
 */
const ROWS: ReadonlyMap<string, Item> = new Map<string, Item>([
  ['mail.label', { item: 'label' }],
  ['mail.archive', { item: 'archive' }],
  ['mail.save_draft', { item: 'draft', holds: comesBack }],
  ['things.add', { item: 'todo', holds: comesBack }],
  ['bear.add', { item: 'note', holds: comesBack }],
  ['bear.change', { item: 'note', holds: comesBack }],
  ['calendar.create', EVENT],
  ['calendar.update', EVENT],
  ['calendar.delete', GONE_EVENT],
  ['reminders.create', { item: 'reminder' }],
  ['files_write.write', { item: 'file', holds: keepsInFolder }],
  ['files_write.edit', { item: 'file', holds: keepsInFolder }],
  ['files_write.move', { item: 'file', holds: (a) => Array.isArray(a.target['pairs']) && keepsInFolder(a) }],
  ...['sheet.create', 'doc.create', 'doc.pdf'].map((operation): [string, Item] => [
    operation,
    { item: 'file', holds: keepsInFolder },
  ]),
  ...['sheet.edit', 'sheet.undo', 'doc.edit'].map((operation): [string, Item] => [
    operation,
    { item: 'file', holds: (a) => (isOnline(a) ? keepsPlain(a) : keepsInFolder(a)) },
  ]),
]);

/**
 * They change the owner's own things too, but only full access lets them go unasked (R-163), and the changes of a file
 * that are not free for want of a kept version. What goes to the Trash states with `trashes` how much it is.
 */
const WITH_ACCESS: ReadonlySet<string> = new Set([
  ...['mail.trash', 'files_write.move', 'files_write.trash'],
  // Of a command only an install is an effect outside. It says so of packages pinned by digest and out for a week.
  'shell.run',
  // The bot's own Mac holds nothing of the owner's. A repository of others states its risk, and asks whatever was signed.
  ...['own_mac.open', 'own_mac.run', 'own_mac.give', 'own_mac.skill', 'own_mac.agent'],
]);

/** For the test that holds the rows against what is registered. */
export const FREE_OPERATIONS: readonly string[] = [...ROWS.keys()];

const rowOf = (a: Pick<Call, 'tool' | 'operation'>): Item | undefined =>
  mcpServer(a.tool) === null ? ROWS.get(`${a.tool}.${a.operation}`) : undefined;

/** Whether it says that it changes only the owner's own, and is one that may say so. Then its store is read. */
export const claimsOwn = (a: Call): boolean =>
  a.reach === 'own' &&
  a.effect !== 'read' &&
  a.effect !== 'internal_write' &&
  (rowOf(a) !== undefined || WITH_ACCESS.has(`${a.tool}.${a.operation}`));

/** The effects before which it is read who sees their place: those, and every change of a calendar, whoever is invited. */
export const readsStore = (a: Call): boolean =>
  claimsOwn(a) || (changesCalendar(a) && a.effect !== 'read' && a.effect !== 'internal_write');

/**
 * What the owner ordered at home, in the words of this run or on a standing signature (R-709). The tool of the house says
 * so from their own words, for a run that they attend, and states a risk for what still needs a signature.
 */
const isOrderedAtHome = ({ a, run, external }: Case): boolean =>
  external && run.attended && a.tool === 'house' && a.target['ordered'] === true && a.risks.length === 0;

/** The rule that lets this effect go unasked at step 5, or null. Steps 1 to 4 come first and win. */
export function freeRule(c: Case): string | null {
  const { a } = c;
  if (isOrderedAtHome(c) && !requiresProof(c.t)) return 'free.home';
  const row = rowOf(a);
  if (row === undefined || !c.external || c.sends || !claimsOwn(a)) return null;
  if (a.store?.access !== 'only_owner' || a.risks.length > 0 || c.recipients.length > 0) return null;
  return row.holds?.(a) === false || row.now?.(c) === false ? null : `free.${row.item}`;
}

/** Of an effect that would be free, were it known that nobody else reads the place. Its ask says so. */
export function sharedRule({ a }: Case): 'store.shared' | 'store.unknown' | null {
  const row = rowOf(a);
  if (row === undefined || !claimsOwn(a) || row.holds?.(a) === false) return null;
  if (a.store?.access === 'only_owner') return null;
  return a.store?.access === 'shared' ? 'store.shared' : 'store.unknown';
}

/**
 * It has a Mac of the owner listen to the room. That stays in here and is no small thing all the same: whoever is there is
 * written down, and macOS asks for the microphone only once (R-680). To end it takes nothing from anybody.
 */
export const listens = ({ tool, operation }: Pick<Call, 'tool' | 'operation'>): boolean =>
  tool === 'meeting' && operation === 'start';

/** It reaches somebody or changes something outside, and is not one of the owner's own small things (R-155). */
export const hasWeight = (c: Case): boolean =>
  listens(c.a) || (c.external && c.a.effect !== 'read' && freeRule(c) === null);
