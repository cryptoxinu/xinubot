import type { JsonObject } from '@xinu/proto';
import type { Credentials } from '../../../connections/types.ts';
import { EffectNotApplied } from '../../../engine/types.ts';
import type { Http } from '../../../web/http.ts';
import { idIn, namesIn, textIn } from '../client.ts';
import type { Gmail } from '../gmail.ts';
import { GRAPH } from '../graph.ts';
import { askOnce } from '../post/once.ts';
import { beforeIt } from '../post/types.ts';
import { type Changer, type LabelChange, type Moved, type WithLabels, holds } from './types.ts';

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

/** At Google the inbox is a label like any other, so a mail is archived by taking that one off. */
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
    ...[c, id, was, { add, remove }]: [Credentials, string, WithLabels, LabelChange]
  ): Promise<boolean> => {
    const { ids } = await beforeIt(() => this.#gmail.labels(c));
    const observed = was.labelIds;
    if (ids === null || observed === undefined)
      throw new EffectNotApplied('the mail service did not identify the labels');
    // Resolve every name before creating anything. Only a name absent both times can be made.
    const idOf = (name: string): string | undefined => {
      const key = name.toLowerCase();
      const labelId = ids.get(key);
      if (labelId !== observed.get(key)) throw new EffectNotApplied('the mail service changed a label id');
      return labelId;
    };
    const removeLabelIds = remove.map((name) => {
      const labelId = idOf(name);
      if (labelId === undefined)
        throw new EffectNotApplied('the mail service did not identify a label to remove');
      return labelId;
    });
    const additions = add.map((name) => ({ name, labelId: idOf(name) }));
    const addLabelIds: string[] = [];
    // One that the owner does not have yet is made. When the change itself then fails, an empty label is all that stays.
    for (const { name, labelId } of additions) addLabelIds.push(labelId ?? (await this.#make(c, name)));
    return this.#modify(c, id, { add: addLabelIds, remove: removeLabelIds });
  };
  async move(c: Credentials, id: string, to: 'inbox' | 'archive'): Promise<Moved> {
    const [add, remove] = to === 'inbox' ? [['INBOX'], []] : [[], ['INBOX']];
    return { id, isSeen: await this.#modify(c, id, { add, remove }) };
  }
  async #make(c: Credentials, name: string): Promise<string> {
    const made = await this.#post(c, '/labels', { name });
    const id = textIn(made, 'id');
    // It is not known whether it was made, and nothing has happened to the mail yet.
    return beforeIt(() => {
      if (id === '') throw new Error('the new label has no id');
      return id;
    });
  }
  /** Google answers with the mail and all its labels as they are then. */
  async #modify(c: Credentials, id: string, change: LabelChange): Promise<boolean> {
    const at = await beforeIt(() => idIn(id));
    const body = { addLabelIds: [...change.add], removeLabelIds: [...change.remove] };
    const labels = namesIn(await this.#post(c, `/messages/${at}/modify`, body), 'labelIds');
    if (labels !== null && (holds(labels, 'TRASH') || holds(labels, 'SPAM'))) return false;
    return shows(labels, change);
  }
  #post(c: Credentials, path: string, body: JsonObject): Promise<JsonObject> {
    const url = `${GMAIL_ME}${path}`;
    return askOnce(this.#http, c, { url, type: JSON_TYPE, body: JSON.stringify(body) }, NEVER);
  }
}

const GRAPH_MAILS = 'https://graph.microsoft.com/v1.0/me/messages';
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
    ...[c, id, was, { add, remove }]: [Credentials, string, WithLabels, LabelChange]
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
    return shows(namesIn(now, 'categories'), { add, remove });
  };
  async move(c: Credentials, id: string, to: 'inbox' | 'archive', folder?: string): Promise<Moved> {
    const at = await beforeIt(() => idIn(id));
    const q = { url: `${GRAPH_MAILS}/${at}/move`, type: JSON_TYPE, headers: GRAPH.headers };
    const moved = await askOnce(this.#http, c, { ...q, body: JSON.stringify({ destinationId: to }) }, NEVER);
    // The id stays the same across folders. Check both the mail and the destination read before the move.
    const isSeen = textIn(moved, 'id') === id && folder !== '' && textIn(moved, 'parentFolderId') === folder;
    return { id, isSeen };
  }
}
