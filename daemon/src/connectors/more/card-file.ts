import { randomUUID } from 'node:crypto';
import { XinuError } from '../../errors.ts';
import type { Store } from '../../store/index.ts';
import type { ToolContext } from '../../tools/types.ts';
import { filesHere } from '../../voices/chat-files.ts';
import { fileName } from '../mail/as-sent.ts';

export function cardFile(store: Store, ctx: ToolContext, a: Record<string, string>) {
  const name = a['name'] ?? '';
  const sha256 = a['sha256'] ?? '';
  if (!name || fileName(name) !== name || /["\r\n]/.test(name))
    throw new XinuError('invalid_argument', 'Choose a plain file name.');
  const [file] = store.readTx((r) => filesHere(r, [{ name, sha256 }], ctx.threadId));
  if (file?.size === undefined || file.size > 10 * 1024 * 1024)
    throw new XinuError('invalid_argument', 'Choose a file up to 10 MiB.');
  return { name, sha256, size: file.size };
}

export async function upload(file: ReturnType<typeof cardFile>, ctx: ToolContext) {
  const boundary = 'Xinu' + randomUUID();
  const type = 'multipart/form-data; boundary=' + boundary;
  const parts = [
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
    ),
  ];
  let size = 0;
  for await (const chunk of ctx.blobs.open(file.sha256)) {
    ctx.signal.throwIfAborted();
    size += chunk.length;
    if (size > file.size) throw new XinuError('superseded', 'The file size changed.');
    parts.push(Buffer.from(chunk));
  }
  if (size !== file.size) throw new XinuError('superseded', 'The file size changed.');
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`));
  return { type, body: Buffer.concat(parts) };
}
