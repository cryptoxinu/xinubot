import type { Json } from '@xinu/proto';
import { sendTargetOf } from '../../policy/case.ts';
import { mcpServer } from '../../policy/settings.ts';
import type { ProposedAction } from '../../policy/types.ts';
import type { Act } from '../schema/types.ts';
import { ACTS, inOrder } from '../teach/bans.ts';

/** What code knows of one call before it is done. Nothing in it is the model's word for what the call is. */
export type Proposed = Pick<
  ProposedAction,
  'tool' | 'operation' | 'effect' | 'risks' | 'subject' | 'target' | 'payload' | 'account'
> &
  Partial<
    Pick<
      ProposedAction,
      'address' | 'typed' | 'sink' | 'recipients' | 'reach' | 'trashes' | 'audience' | 'eachAddress'
    >
  >;

/** The acts that a call is, and those that it may be for all that code can tell. */
export interface Doing {
  is: Act[];
  maybe: Act[];
}
const ALL: readonly Act[] = ACTS.map(([, act]) => act);
const NOTHING: Doing = { is: [], maybe: [] };
const doing = (is: readonly Act[], maybe: readonly Act[] = []): Doing => ({
  is: inOrder(is),
  maybe: inOrder(maybe).filter((act) => !is.includes(act)),
});

/**
 * Our own tools whose effects are none of these acts, but for the operations named here. A tool that is in neither list
 * may be any of them, so a new one asks where a rule stands until somebody has put it here.
 */
const OURS: Readonly<Record<string, Readonly<Record<string, readonly Act[]>>>> = {
  files_write: { trash: ['delete'] },
  ...{ sheet: {}, doc: {}, shell: {}, house: {}, bot_admin: {}, schedule: {}, skill: {}, skill_admin: {} },
  ...{ sign_in: {}, lookup: {}, plug_in: {} },
};
/** What changes only things in here, and takes away something that the owner sees. */
const TAKES_AWAY: ReadonlySet<string> = new Set(['tracker.remove']);

/** A Trash of a Mac, in the home folder or on another disk: what is moved there is deleted to its owner. */
const IN_TRASH = /\/\.Trash(?:es)?(?:\/|$)/iu;
/** What our own tool does by where it puts a thing (R-606, point 9). */
const isIntoTrash = ({ tool, operation, target }: Proposed): boolean =>
  tool === 'files_write' &&
  operation === 'move' &&
  typeof target['to'] === 'string' &&
  IN_TRASH.test(target['to']);

const set = (words: string): ReadonlySet<string> => new Set(words.trim().split(/\s+/));
type Row = readonly [ReadonlySet<string>, Doing];
/** What the name of a tool or of a control says is done, in small letters and without accents. */
const VERBS: readonly Row[] = [
  [
    set(`buy purchase order preorder pay checkout charge donate bid rent kaufen kaufe bezahlen bezahle zahlen bestellen
      bestelle kostenpflichtig acheter payer commander comprar pagar pedir`),
    doing(['buy'], ['book']),
  ],
  [set('book rebook reserve buchen buche reservieren reserver reservar'), doing(['book'], ['buy'])],
  [
    set(`send reply forward tweet retweet dm broadcast respond invite senden sende schicken abschicken antworten
      weiterleiten envoyer repondre enviar responder`),
    doing(['send']),
  ],
  [set('delete destroy erase purge trash wipe loschen supprimer effacer eliminar borrar'), doing(['delete'])],
  [
    set('submit apply enroll enrol absenden einreichen bewerben soumettre postuler'),
    doing(['submit'], ['send']),
  ],
];
/** Whether it is one of the acts, the word alone does not say. */
const MAY_BE: readonly Row[] = [
  [
    set('remove drop cancel discard clear reset void entfernen stornieren annuler quitar cancelar'),
    doing([], ['delete']),
  ],
  [set('transfer subscribe upgrade renew approve'), doing([], ['buy'])],
  [set('schedule'), doing([], ['book', 'send'])],
  [
    set(`post publish share email mail message comment assign notify mention request teilen veroffentlichen partager
      publier compartir publicar`),
    doing([], ['send']),
  ],
  [set('register signup join sign'), doing([], ['submit'])],
];
/** Together with the thing that they make they say it: "create payment", "place order", "post message". */
const MAKES =
  set(`create add make place insert confirm complete finalize finish post accept execute capture process send
  bestatigen confirmer confirmar`);
const MADE: readonly Row[] = [
  [
    set(`order orders payment payments purchase charge transaction checkout subscription transfer payout money funds bid
      bestellung zahlung commande paiement pedido pago compra`),
    doing(['buy'], ['book']),
  ],
  [
    set('booking bookings reservation reservations buchung reservierung reserva reservas'),
    doing(['book'], ['buy']),
  ],
  [set('message messages dm sms tweet invitation invite nachricht'), doing(['send'])],
  [set('email emails mail reply comment comments post posts kommentar'), doing([], ['send'])],
  [set('appointment termin'), doing([], ['book'])],
  [set('submission'), doing(['submit'])],
  [set('application form registration bewerbung antrag formulaire solicitud'), doing([], ['submit'])],
];
/** None of the acts, when nothing else in the name says otherwise. */
const HARMLESS =
  set(`get list read search find fetch view show describe count query look check lookup browse open close
  edit rename move copy duplicate label tag star unstar pin unpin mark archive save sort filter append create add insert
  write update set change modify patch upload download import export sync refresh follow like merge suchen anzeigen
  speichern umbenennen rechercher afficher buscar guardar`);

/** "createDraftMessage", "gmail.send-mail" and "Jetzt buchen" as words. */
const wordsOf = (text: string): string[] =>
  text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replaceAll(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w !== '');

const INTO_TRASH =
  /(?:^| )(?:(?:to|into) (?:the )?(?:trash|recycle bin)|in den papierkorb|a la papelera)(?: |$)/u;

/** What a name says that a call does. Null: it says nothing that code knows. */
export function doingIn(name: string): Doing | null {
  const words = wordsOf(name);
  const known = [...VERBS, ...MAY_BE];
  const first = words.find((w) => HARMLESS.has(w) || known.some(([of]) => of.has(w)));
  // "Move to Trash" opens with a harmless word, and is a deletion all the same (R-606, point 9).
  const isTrashed = INTO_TRASH.test(words.join(' '));
  if (first === undefined) return isTrashed ? doing(['delete']) : null;
  const isMade = words.some((w) => MAKES.has(w));
  // Nothing goes out with a draft.
  if (words.includes('draft') && !words.some((w) => VERBS.some(([of]) => of.has(w)))) return NOTHING;
  const found = [
    ...VERBS.filter(([of]) => of.has(first)),
    ...(isMade ? MADE.filter(([of]) => words.some((w) => of.has(w))) : []),
  ].map(([, d]) => d);
  // "Search and book": what stands behind another verb may be done too. In "delete comment" the comment is a thing.
  const also = words.filter((w, i) => w === first || /^(?:and|or|und|oder|et|y)$/.test(words[i - 1] ?? ''));
  const others = [
    ...VERBS.filter(([of]) => words.some((w) => of.has(w))),
    ...MAY_BE.filter(([of]) => also.some((w) => of.has(w))),
  ].map(([, d]) => d);
  return doing(
    [...found.flatMap((d) => d.is), ...(isTrashed ? (['delete'] as const) : [])],
    [...found, ...others].flatMap((d) => [...d.is, ...d.maybe]),
  );
}

const isFull = (v: Json | undefined): boolean =>
  (Array.isArray(v) && v.length > 0) || (typeof v === 'string' && v.trim() !== '');
const WHAT = ['action', 'operation', 'op', 'method', 'command'];
const TO = ['to', 'cc', 'bcc', 'recipient', 'recipients', 'attendees', 'invitees', 'guests'];
/** The arguments of a call to a tool of a server, which are its payload. */
function argsOf(payload: Uint8Array): Record<string, Json | undefined> {
  try {
    const v = JSON.parse(new TextDecoder().decode(payload)) as Json;
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}
/** By the name that the owner has signed, and by the argument with which one tool does several things. */
function ofServer(p: Proposed): Doing {
  const args = argsOf(p.payload);
  const what = WHAT.flatMap((k) => (typeof args[k] === 'string' ? [doingIn(args[k].slice(0, 80))] : []));
  const all = [doingIn(p.tool.split(':').slice(2).join(':')), ...what];
  const known = all.filter((d) => d !== null);
  const people = TO.some((k) => isFull(args[k])) ? (['send'] as const) : [];
  return doing(
    known.flatMap((d) => d.is),
    known.length < all.length ? ALL : [...known.flatMap((d) => d.maybe), ...people],
  );
}

const BROWSER = 'browser';
/**
 * On a page code reads from the form and its fields what an act is (R-540). One that only looks something up is none of
 * these acts, whatever its control is called, and what is filled into a field goes nowhere before something is pressed.
 */
const isHarmlessThere = ({ target, typed, risks }: Proposed): boolean =>
  risks.length === 0 && (target['class'] === 'lookup' || target['class'] === 'read' || typed !== undefined);

/** What a call does, by its facts. Where a page or a tool leaves it open whether it books or buys, it is both. */
export function doingOf(p: Proposed): Doing {
  const { target, risks } = p;
  // A message is nothing else, wherever it goes.
  if (sendTargetOf(target) !== null) return doing(['send']);
  const people = [...(p.recipients ?? []), ...(p.audience?.recipients ?? [])];
  const isMoney = risks.includes('purchase') || p.reach === 'money';
  const stated: Act[] = [
    ...(people.length > 0 || isFull(target['attendees']) || isFull(target['invitees'])
      ? ['send' as const]
      : []),
    ...(isMoney ? (['book', 'buy'] as const) : []),
    ...(risks.includes('sign') ? ['submit' as const] : []),
    ...(risks.includes('permanent_delete') || risks.includes('bulk_trash') ? ['delete' as const] : []),
  ];
  const { tool, operation, effect } = p;
  if (effect === 'read' || effect === 'internal_write')
    return doing([...stated, ...(TAKES_AWAY.has(`${tool}.${operation}`) ? ['delete' as const] : [])]);
  const ours = Object.hasOwn(OURS, tool) ? OURS[tool] : undefined;
  if (ours !== undefined)
    return doing([...stated, ...(ours[operation] ?? []), ...(isIntoTrash(p) ? ['delete' as const] : [])]);
  if (tool === BROWSER && isHarmlessThere(p)) return doing(stated);
  const control = target['control'];
  const named =
    mcpServer(tool) !== null ? ofServer(p) : doingIn(typeof control === 'string' ? control : operation);
  // Code could not tell what the control does, so its name is no proof that it does nothing else.
  const isOpen = named === null || risks.includes('unclassified_control') || risks.includes('desktop_commit');
  return doing([...stated, ...(named?.is ?? [])], isOpen ? ALL : named.maybe);
}
