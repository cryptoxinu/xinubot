import type { LibraryFile, LibraryFilesPage, LibraryFilesQuery } from '@xinu/proto';
import { letGoFiles } from '../../backup/known.ts';
import { XinuError } from '../../errors.ts';
import { CHAT_FILES_JSON_NAMES } from '../../find/chat-files.ts';
import { type RouteInput, mount } from '../../routes.ts';
import { type Row, fitting } from '../../store/index.ts';
import { mediaTypeOf } from '../files.ts';
import { PAGE_BYTES } from '../sync.ts';

const PAGE = 50;
const NEWEST = 'at DESC, source_id DESC, part DESC';

/**
 * Keep the newest visible occurrence of each displayed name and digest before applying the cursor. Otherwise
 * an older copy turns up again on the next page. Backup can record a loss even when a reference cannot be marked.
 */
const FILES = `
  WITH file_threads(id) AS (
    SELECT id FROM threads WHERE (private_to IS NULL OR private_to = $device)
      AND ($space IS NULL OR space = $space) AND ($bot IS NULL OR bot = $bot)
  ), visible AS (
    SELECT digest, xinu_file_name(name) AS name, media_type, at, thread_id, source_id, part
    FROM (${CHAT_FILES_JSON_NAMES}) x
    WHERE (shown_to IS NULL OR $device IN (SELECT value FROM json_each(x.shown_to)))
      AND digest NOT IN (SELECT value FROM json_each($lost))
  ), ranked AS (
    SELECT visible.*, row_number() OVER (PARTITION BY digest, name ORDER BY ${NEWEST}) AS occurrence
    FROM visible WHERE $q = '' OR instr(xinu_fold(name), xinu_fold($q)) > 0
  )
  SELECT x.*, t.bot, t.space, b.media_type AS stored_type, b.size
    FROM ranked x JOIN threads t ON t.id = x.thread_id JOIN blobs b ON b.sha256 = x.digest
    WHERE occurrence = 1 AND ($at IS NULL OR (at, source_id, part) < ($at, $source, $part))
    ORDER BY ${NEWEST} LIMIT ${PAGE + 1}`;

/** A position, independent of whether the message or card is still there. An attachment's position breaks ties. */
function position(after?: string) {
  if (after === undefined) return { at: null, source: null, part: null };
  const [, at, source, part] =
    /^(\d{1,16})\.((?:msg|crd)_[0-9A-HJKMNP-TV-Z]{26})\.(\d{1,8})$/.exec(after) ?? [];
  if (source === undefined || !Number.isSafeInteger(Number(at)))
    throw new XinuError('invalid_argument', 'the file cursor is not valid');
  return { at: Number(at), source, part: Number(part) };
}

const fileOf = (row: Row): LibraryFile => ({
  blob: String(row['digest']),
  name: String(row['name']),
  mediaType: mediaTypeOf(String(row['media_type'] ?? row['stored_type'])),
  size: Number(row['size']),
  threadId: String(row['thread_id']),
  bot: String(row['bot']),
  space: String(row['space']),
  createdAt: Number(row['at']),
});

export function mountLibrary(): void {
  mount<RouteInput<null, LibraryFilesQuery>, LibraryFilesPage>('GET /library/files', {
    handle(t, { query: { space, bot, q, after } }, c) {
      if (space === undefined && bot === undefined)
        throw new XinuError('invalid_argument', 'choose a bot or a space');
      const rows = t.prepare(FILES).all({
        device: c.deviceId,
        space: space ?? null,
        bot: bot ?? null,
        q: q?.trim() ?? '',
        lost: JSON.stringify(letGoFiles(t)),
        ...position(after),
      });
      // A card, unlike an attachment, has no small bound on its name.
      const candidates = rows.slice(0, PAGE).map(fileOf);
      const sizes = candidates.map((file) => ({ size: Buffer.byteLength(JSON.stringify(file)) }));
      const files = candidates.slice(0, fitting(sizes, PAGE_BYTES));
      const last = rows[files.length - 1];
      if (rows.length === files.length || last === undefined) return { status: 200, response: { files } };
      const next = `${Number(last['at'])}.${String(last['source_id'])}.${Number(last['part'])}`;
      return { status: 200, response: { files, next } };
    },
  });
}
