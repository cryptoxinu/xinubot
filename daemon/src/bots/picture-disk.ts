import {
  closeSync,
  constants,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
} from 'node:fs';
import { join } from 'node:path';
import { sha256Hex } from '@xinu/proto/signing';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { BlobStore, Store } from '../store/index.ts';
import { putFile } from './git/objects.ts';
import { isBotSlug } from './names.ts';
import { savedPicture } from './picture-refs.ts';
import { PICTURE_FILE } from './work-files.ts';

/**
 * The bot's local JPEG is a working copy, like BOT.yaml. It is outside Git, never an input to the gateway.
 * Rebuild it from the referenced bytes after a restore or an interrupted commit.
 */
export function showPictures(
  root: string,
  store: Store,
  blobs: BlobStore,
  log: Logger,
  changed?: string,
): void {
  const bots = join(root, 'bots');
  if (!lstatSync(bots, { throwIfNoEntry: false })?.isDirectory()) return;
  for (const slug of changed === undefined ? readdirSync(bots) : [changed]) {
    if (!isBotSlug(slug)) continue;
    try {
      const folder = join(bots, slug);
      if (!lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) continue;
      const sha = store.readTx((r) => savedPicture(r, slug));
      show(folder, blobs, sha);
    } catch (e) {
      // One damaged picture must not keep the others from coming back.
      log.error('bots.picture', e, { bot: slug });
    }
  }
}

function show(folder: string, blobs: BlobStore, sha: string | null): void {
  const path = join(folder, PICTURE_FILE);
  const current = lstatSync(path, { throwIfNoEntry: false });
  if (current !== undefined && !current.isFile()) return;
  const bytes = sha === null ? null : blobs.readNow(sha);
  if (bytes === null || sha256Hex(bytes) !== sha) {
    if (current !== undefined) {
      unlinkSync(path);
      if (readdirSync(folder).length === 0) rmdirSync(folder);
    }
    if (sha !== null) throw new XinuError('not_found', 'the saved bot picture is missing or damaged');
    return;
  }
  if (current?.size === bytes.length && current.nlink === 1 && (current.mode & 0o777) === 0o600) {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      if (sha256Hex(readFileSync(fd)) === sha) return;
    } finally {
      closeSync(fd);
    }
  }
  putFile(path, bytes);
}
