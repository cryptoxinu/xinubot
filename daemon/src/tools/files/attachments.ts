import { extname } from 'node:path';
import type { AttachmentBlock, MessageBlock } from '@xinu/proto';
import { type Workspace, safeName } from '../../engine/workspace.ts';
import { XinuError } from '../../errors.ts';
import { isAlone, isOfOtherPick, signedFiles } from '../../find/signed.ts';
import { openTo, workOf } from '../../memory/pass/own-messages.ts';
import { linkedInput } from '../../runtime/linked-input.ts';
import { TALK } from '../../store/forks.ts';
import { type KnownFile, knownFile } from '../../store/file-records.ts';
import { isAsGuest, isForeign } from '../../store/guests.ts';
import type { Store, Tx } from '../../store/index.ts';
import { unreadKind } from './kinds.ts';
import { isListening, readerOf } from './previews.ts';

type Attached = Pick<AttachmentBlock, 'blob' | 'name' | 'mediaType' | 'lost'>;
/** The newest ones of a thread are at hand; an older file can still be read by its digest. */
const MOST = 30;

/**
 * The name of an attachment under `files/in/`. It depends on the file alone, so the path that a model read in an
 * earlier run of the thread leads to the same file in this one, though each run has a workspace of its own.
 */
export const placedName = ({ blob, name }: Pick<Attached, 'blob' | 'name'>): string =>
  safeName(name, `-${blob.slice(0, 6)}`);

/** What the model is told of an attachment: where it is and, when nothing here reads it, that nobody has (rule 29). */
export function whereabouts(b: Attached): string {
  if (b.lost === true) return 'lost: it was damaged and there is no copy of it';
  const at = `at in/${placedName(b)}`;
  const kind = unreadKind(b.name, b.mediaType);
  if (kind === null) return at;
  const by = readerOf(extname(b.name));
  if (kind === 'sound') {
    if (by !== undefined)
      return `${at}, not read; ${by} writes down what is said in it. Nothing here sees the pictures of a film`;
    return isListening()
      ? `${at}, not read: nothing here can watch a film or open a recording of this kind. Say so, and ask for a copy as .m4a or .mp4, for a still picture of it or for its words`
      : `${at}, not read: nothing here can watch a film or listen to a recording now. Say so, and ask for a still picture of it or for its words`;
  }
  return `${at}, not read${by === undefined ? ': no tool here can read this kind yet' : `; ${by} reads it`}`;
}

/**
 * What a run knows of a file that it names by its digest. A guest knows what is its own, what it was called with, and what
 * its own steps have brought up; the last two for that one run (1223). A run without the owner is not given what the owner
 * once chose for another one, unless a sheet that they have signed names it (L47, rule 16). Nor is any run given what came
 * only with words for another model (R-736).
 */
export function heldFile(
  r: Pick<Tx, 'prepare'>,
  digest: string,
  { runId, threadId }: { runId?: string; threadId: string },
): KnownFile | null {
  if (runId === undefined) return givenFile(r, digest, { threadId });
  return isWithheld(r, digest, { runId, threadId }) ? null : givenFile(r, digest, { runId, threadId });
}
/**
 * Whether these bytes are here, but not for this run. Whoever takes a file by a digest that a model names asks this, wherever
 * else the file was shown.
 */
export const isWithheld = (
  r: Pick<Tx, 'prepare'>,
  digest: string,
  at: { runId: string; threadId: string },
): boolean => isOnlyChosen(r, digest, at) || isReserved(r, digest, at);
/** Whether they came only with words for one model alone, which has not answered them and is not the one at work (R-736). */
export const isReserved = (
  r: Pick<Tx, 'prepare'>,
  digest: string,
  at: { runId: string; threadId: string },
): boolean => reservedFiles(r, at, digest).has(digest);
/** Whether the owner only chose them for another run, and this one goes on without them (L47, rule 16). */
const isOnlyChosen = (
  r: Pick<Tx, 'prepare'>,
  digest: string,
  at: { runId: string; threadId: string },
): boolean =>
  isOfOtherPick(r, digest, at) && !(linkedInput()?.files(r, at.runId) ?? []).some((f) => f.blob === digest);
/** The same without a look at who chose it, for a search that only names it on a card. */
export function givenFile(
  r: Pick<Tx, 'prepare'>,
  digest: string,
  { runId, threadId }: { runId?: string; threadId: string },
): KnownFile | null {
  const isKept = isForeign(r, digest, threadId) && (runId === undefined || !hadBy(r, runId).has(digest));
  return isKept ? null : knownFile(r, digest, threadId);
}
/** The files that this run was given, and those that its steps have brought up. */
const hadBy = (r: Pick<Tx, 'prepare'>, runId: string): Set<string> =>
  new Set([
    ...(linkedInput()?.files(r, runId) ?? []).map((f) => f.blob),
    ...r
      .prepare('SELECT k.sha256 FROM steps s JOIN file_records k ON k.holder = s.id WHERE s.run_id = ?')
      .all([runId])
      .map((k) => String(k['sha256'])),
  ]);

/**
 * What bots have read of files and seen in pictures that this run may not open, although its space has them (`doc_files`,
 * `picture_refs`). A search shows and counts nothing of them, or a guest would find there what is in a file that it was
 * not given (1203), and another model what came with words that were for one alone (R-736).
 */
export function withheldDocuments(
  r: Pick<Tx, 'prepare'>,
  { runId, threadId, space }: { runId: string; threadId: string; space: string },
): string[] {
  // Most conversations have no guest and name no model, and then nothing more is asked.
  const isGuest = isAsGuest(r, threadId);
  const reserved = reservedFiles(r, { runId, threadId });
  if (!isGuest && reserved.size === 0) return [];
  const all = r
    .prepare(
      `SELECT id, substr(place, 6) AS digest FROM doc_files WHERE space = ?1 AND place GLOB 'blob:*'
       UNION ALL SELECT id, blob FROM picture_refs WHERE space = ?1`,
    )
    .all([space])
    .map((d) => ({ id: String(d['id']), digest: String(d['digest']) }));
  const foreign = isGuest ? all.filter((d) => isForeign(r, d.digest, threadId)) : [];
  const had = foreign.length === 0 ? new Set<string>() : hadBy(r, runId);
  const kept = all.filter((d) => reserved.has(d.digest));
  return [...new Set([...kept, ...foreign.filter((d) => !had.has(d.digest))].map((d) => d.id))];
}
/**
 * The files that came into the space of this conversation only with words for one model alone, which has not answered them,
 * and that is not the one at work (R-736). The same bytes in any other message that this conversation may know of, on a card
 * or from a step are there as ever, and so is what was given to this run or chosen by the owner here. `digest`: only this one
 * is looked at.
 */
function reservedFiles(
  r: Pick<Tx, 'prepare'>,
  at: { runId: string; threadId: string },
  digest?: string,
): Set<string> {
  const rows = r
    .prepare(
      `SELECT f.sha256, m.id FROM file_refs f JOIN messages m ON m.id = f.message_id
         JOIN threads t ON t.id = m.thread_id LEFT JOIN runs x ON x.id = m.run_id
       WHERE m.role = 'owner' AND t.space = (SELECT space FROM threads WHERE id = ?1)
         AND (m.run_id IS NULL OR x.named <> '[]') ${digest === undefined ? '' : 'AND f.sha256 = ?2'}`,
    )
    .all([at.threadId, ...(digest === undefined ? [] : [digest])])
    .map((m) => ({ digest: String(m['sha256']), id: String(m['id']) }));
  const open = openTo(
    r,
    workOf(r, at.runId),
    rows.map((m) => m.id),
  );
  const closed = rows.filter((m) => !open.has(m.id));
  if (closed.length === 0) return new Set();
  const shut = new Set(closed.map((m) => m.id));
  const handed = new Set(
    [...(linkedInput()?.files(r, at.runId) ?? []), ...chosenFor(r, at)].map((f) => f.blob),
  );
  return new Set(
    closed.map((m) => m.digest).filter((d) => !handed.has(d) && knownFile(r, d, at.threadId, shut) === null),
  );
}

/**
 * Puts the attachments of the messages that the runs of this thread have taken in where the tools find them, with those of
 * the talk that it goes on from, the files that the owner has chosen on a card of a search (L47), and for a guest those that
 * it was called with (1182). Without the owner there, only what was chosen for this very run, and what a sheet that they
 * have signed names by its digest. What came with the name of a model that never answered is not put there (R-736).
 */
export async function placeAttachments(
  o: { store: () => Store; workspaces: Workspace },
  run: { runId: string; threadId: string },
): Promise<void> {
  await o.workspaces.open(run.runId);
  const { rows, lent, chosen } = o.store().readTx((r) => ({
    lent: linkedInput()?.files(r, run.runId) ?? [],
    chosen: chosenFor(r, run),
    rows: openRows(
      r,
      run.runId,
      r
        .prepare(
          `${TALK} SELECT m.id, m.blocks FROM talk CROSS JOIN messages m ON m.thread_id = talk.thread AND m.n <= talk.last
         WHERE m.run_id IS NOT NULL AND m.blocks LIKE '%"attachment"%' ORDER BY m.n DESC LIMIT ${MOST}`,
        )
        .all([run.threadId]),
    ),
  }));
  const files = [...lent, ...rows.flatMap((m) => JSON.parse(String(m['blocks'])) as MessageBlock[])]
    .filter((b) => b.type === 'attachment')
    .filter((b) => b.lost !== true)
    .slice(0, MOST);
  for (const f of [...files, ...chosen])
    // One that the bot has changed, renamed or put away since stays as it is.
    await o.workspaces
      .placeOnce(run.runId, { blob: f.blob, threadId: run.threadId }, placedName(f))
      .catch((e: unknown) => {
        // It was purged. Its message is about to go too.
        if (!(e instanceof XinuError) || e.code !== 'not_found') throw e;
      });
}

const openRows = <T extends Record<string, unknown>>(
  r: Pick<Tx, 'prepare'>,
  runId: string,
  rows: readonly T[],
): T[] => {
  const open = openTo(
    r,
    workOf(r, runId),
    rows.map((m) => String(m['id'])),
  );
  return rows.filter((m) => open.has(String(m['id'])));
};

/** The files of a search that this run may have, each under the name by which the conversation knows it. */
function chosenFor(
  r: Pick<Tx, 'prepare'>,
  { runId, threadId }: { runId: string; threadId: string },
): { blob: string; name: string }[] {
  const all = r
    .prepare(
      `SELECT picked ->> 'blob' AS blob, picked ->> 'name' AS name, run_id FROM find_picks
       WHERE thread_id = ? AND used_at IS NOT NULL AND goal ->> 'kind' <> 'draft' ORDER BY used_at DESC LIMIT ${MOST}`,
    )
    .all([threadId])
    .map((x) => ({ blob: String(x['blob']), name: String(x['name']), isOwn: x['run_id'] === runId }));
  if (!isAlone(r, runId)) return all;
  const signed = signedFiles(r, runId);
  const known = new Set(all.map((f) => f.blob));
  return [
    ...all.filter((f) => f.isOwn || signed.has(f.blob)),
    ...[...signed].flatMap(([blob, name]) => (known.has(blob) ? [] : [{ blob, name }])),
  ];
}
