import type { JsonObject } from '@xinu/proto';
import type { Credentials } from '../../../connections/types.ts';
import { EffectNotApplied } from '../../../engine/types.ts';
import type { Http } from '../../../web/http.ts';
import { idIn, namesIn, textIn } from '../client.ts';
import type { Gmail } from '../gmail.ts';
import { GRAPH } from '../graph.ts';
import { askOnce } from '../post/once.ts';
import { beforeIt } from '../post/types.ts';
import {
  type Changer,
  type LabelChange,
  type LabelPlan,
  type Moved,
  type Way,
  type WithLabels,
  holds,
  isSame,
} from './types.ts';

const JSON_TYPE = 'application/json';
/** Whether the labels in an answer are what they were to become. A missing list shows nothing. */
const shows = (now: readonly string[] | null, { add, remove }: LabelChange): boolean =>
  now !== null && add.every((l) => holds(now, l)) && !remove.some((l) => holds(now, l));
/** The credentials end by themselves with the work that they are for. */
const NEVER = AbortSignal.any([]);

const GMAIL_ME = 'https://gmail.googleapis.com/gmail/v1/users/me';
/** The names that Google keeps for itself. As a label each of them moves, deletes or marks a mail. */
const GOOGLES =
  /^(?:inbox|spam|trash|unread|starred|important|sent|drafts?|chats?|scheduled|snoozed|all mail|category_.*)$/i;

/** What Google calls each place. The archive is no label but the want of both. */
const LABEL_OF = { inbox: ['INBOX'], archive: [], bin: ['TRASH'] } as const;

/** At Google the inbox and the Trash are labels like any other, so a mail is archived by taking the first one off. */
export class GmailChanger implements Changer {
  readonly #http: Pick<Http, 'ask'>;
  readonly #gmail: Pick<Gmail, 'labels'>;

  constructor(http: Pick<Http, 'ask'>, gmail: Pick<Gmail, 'labels'>) {
    [this.#http, this.#gmail] = [http, gmail];
  }
  isTaken(name: string): boolean {
    return GOOGLES.test(name.trim());
  }
  readonly label = async (
    ...[c, id, was, plan]: [Credentials, string, WithLabels, LabelPlan]
  ): Promise<boolean> => {
    const { add, remove, wanted } = plan;
    const { ids } = await beforeIt(() => this.#gmail.labels(c));
    const observed = was.labelIds;
    if (ids === null || observed === undefined)
      throw new EffectNotApplied('the mail service did not identify the labels');
    // Even a label already on the mail must still mean the same thing before any write.
    for (const name of [...wanted.add, ...wanted.remove]) {
      const key = name.toLowerCase();
      if (ids.get(key) !== observed.get(key))
        throw new EffectNotApplied('the mail service changed a label id');
    }
    const idOf = (name: string): string => {
      const labelId = ids.get(name.toLowerCase());
      if (labelId === undefined) throw new EffectNotApplied('the mail service did not identify a label');
      return labelId;
    };
    const removeLabelIds = remove.map(idOf);
    const taken = new Set([...observed.values(), ...ids.values()]);
    const missing = add.filter((name) => !ids.has(name.toLowerCase()));
    // One that the owner does not have yet is made. When the change itself then fails, an empty label is all that stays.
    for (const name of missing) {
      const made = await this.#make(c, name, taken);
      taken.add(made);
      ids.set(name.toLowerCase(), made);
    }
    if (missing.length > 0) await beforeIt(() => plan.rememberCreated(ids));
    // An id-only reply cannot show whether a previously unknown name appeared during the write.
    const expected = wanted.remove.every((name) => ids.has(name.toLowerCase()))
      ? { add: wanted.add.map(idOf), remove: wanted.remove.map(idOf) }
      : null;
    return this.#modify(c, id, { add: add.map(idOf), remove: removeLabelIds }, expected);
  };
  async move(c: Credentials, id: string, { from, to }: Way): Promise<Moved> {
    // One request sets both, so that no mail is ever in the Trash and in the inbox.
    const change = { add: LABEL_OF[to], remove: LABEL_OF[from] };
    return { id, isSeen: await this.#modify(c, id, change) };
  }
  async #make(c: Credentials, name: string, taken: ReadonlySet<string>): Promise<string> {
    const made = await this.#post(c, '/labels', { name });
    const id = textIn(made, 'id');
    // It is not known whether it was made, and nothing has happened to the mail yet.
    return beforeIt(() => {
      if (
        !isSame(textIn(made, 'name'), name) ||
        (made['type'] !== undefined && made['type'] !== 'user') ||
        !/^Label_\S+$/.test(id) ||
        taken.has(id)
      )
        throw new Error('the service did not identify a new label of that name');
      return id;
    });
  }
  /** Google answers with the mail and all its labels as they are then. */
  async #modify(
    c: Credentials,
    id: string,
    change: LabelChange,
    expected: LabelChange | null = change,
  ): Promise<boolean> {
    const at = await beforeIt(() => idIn(id));
    const body = { addLabelIds: [...change.add], removeLabelIds: [...change.remove] };
    const labels = namesIn(await this.#post(c, `/messages/${at}/modify`, body), 'labelIds');
    if (expected === null || labels === null || holds(labels, 'SPAM')) return false;
    if (holds(labels, 'TRASH') !== expected.add.includes('TRASH')) return false;
    return expected.add.every((l) => labels.includes(l)) && !expected.remove.some((l) => labels.includes(l));
  }
  #post(c: Credentials, path: string, body: JsonObject): Promise<JsonObject> {
    const url = `${GMAIL_ME}${path}`;
    return askOnce(this.#http, c, { url, type: JSON_TYPE, body: JSON.stringify(body) }, NEVER);
  }
}

const GRAPH_MAILS = 'https://graph.microsoft.com/v1.0/me/messages';
/** The names by which Microsoft takes a folder that every mailbox has. */
const FOLDER_OF = { inbox: 'inbox', archive: 'archive', bin: 'deleteditems' } as const;
/** At Microsoft a label is a category, and the archive is a folder. */
export class GraphChanger implements Changer {
  readonly #http: Pick<Http, 'ask'>;

  constructor(http: Pick<Http, 'ask'>) {
    this.#http = http;
  }
  isTaken(): boolean {
    return false;
  }
  readonly label = async (
    ...[c, id, was, { add, remove, wanted }]: [Credentials, string, WithLabels, LabelPlan]
  ): Promise<boolean> => {
    const at = await beforeIt(() => idIn(id));
    // Microsoft takes the whole list and no single change, so it is told of which state this is the next.
    const categories = [
      ...was.labels.filter((l) => !holds(remove, l)),
      ...add.filter((l) => !holds(was.labels, l)),
    ];
    const now = await askOnce(
      this.#http,
      c,
      {
        ...{ url: `${GRAPH_MAILS}/${at}`, method: 'PATCH', type: JSON_TYPE },
        body: JSON.stringify({ categories }),
        headers: { ...GRAPH.headers, ...(was.tag === undefined ? {} : { 'if-match': was.tag }) },
      },
      NEVER,
    );
    return shows(namesIn(now, 'categories'), wanted);
  };
  async move(c: Credentials, id: string, { to }: Way, folder?: string): Promise<Moved> {
    const at = await beforeIt(() => idIn(id));
    const q = { url: `${GRAPH_MAILS}/${at}/move`, type: JSON_TYPE, headers: GRAPH.headers };
    const body = JSON.stringify({ destinationId: FOLDER_OF[to] });
    const moved = await askOnce(this.#http, c, { ...q, body }, NEVER);
    // The id stays the same across folders. Check both the mail and the destination read before the move.
    const isSeen = textIn(moved, 'id') === id && folder !== '' && textIn(moved, 'parentFolderId') === folder;
    return { id, isSeen };
  }
}
