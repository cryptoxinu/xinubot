import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { type IncomingMessage, request } from 'node:http';
import { pipeline } from 'node:stream/promises';
import { setTimeout } from 'node:timers/promises';
import type { ExportPreview, ExportState, JsonObject } from '@xinu/proto';
import type { ScriptedDevice } from './scripted-client.ts';

/** As often as the app asks for one look before it says that the Mac needs long. */
const LOOKS = 10;
/** On a slow Mac with other tests beside it, one is copied, looked through and sealed in this time. */
const MADE_MS = 180_000;

/**
 * What an export of the space would hold. The daemon copies its database for it and looks through all of that, which can
 * take longer than one request lasts. Then it is asked again, as the app does, and the daemon gives the look that is
 * under way.
 */
export async function lookedExport(phone: ScriptedDevice, space: string): Promise<ExportPreview> {
  for (let left = LOOKS - 1; ; left--) {
    try {
      return (await phone.call('GET', `/exports/preview?space=${space}`)) as unknown as ExportPreview;
    } catch (e) {
      const isSilent = e instanceof Error && e.message.startsWith('no answer');
      if (!isSilent || left === 0) throw e;
    }
  }
}

/** The owner asks for one on this device and signs for it, with the lock of a recovery key when there is one. Gives its id. */
export async function askExport(
  phone: ScriptedDevice,
  space: string,
  recipient: string,
  recovery?: string,
): Promise<string> {
  const asked = {
    space,
    recipients: { key: recipient, ...(recovery === undefined ? {} : { recovery }) },
  };
  const authority = phone.own({ kind: 'export', ...asked }) as unknown as JsonObject;
  return (await phone.change('POST', '/exports', { ...asked, authority }))['exportId'] as string;
}

/** Until it is no longer made, one question at a time. `asked` hears how long each answer took. */
export async function madeExport(
  phone: ScriptedDevice,
  id: string,
  o: { withinMs?: number; asked?: (ms: number) => void } = {},
): Promise<ExportState> {
  const limit = performance.now() + (o.withinMs ?? MADE_MS);
  for (;;) {
    const at = performance.now();
    const e = (await phone.call('GET', `/exports/${id}`)) as unknown as ExportState;
    o.asked?.(performance.now() - at);
    if (e.state !== 'waiting' && e.state !== 'making') return e;
    if (at > limit) throw new Error(`the export does not rest: ${JSON.stringify(e)}`);
    await setTimeout(20);
  }
}

/**
 * Fetches it into a file, as an app does. `cut` is called when the first bytes are there, and no more are taken until
 * it has ended the daemon. Gives whether all of it came.
 */
export async function fetchExport(
  phone: ScriptedDevice,
  id: string,
  to: string,
  cut?: () => Promise<void>,
): Promise<boolean> {
  const path = `/v1/exports/${id}/file`;
  const req = request({ host: '127.0.0.1', port: phone.port, path, headers: phone.headers('GET', path, '') });
  req.end();
  const [res] = (await once(req, 'response')) as [IncomingMessage];
  if (res.statusCode !== 200) throw new Error(`no file: ${res.statusCode}`);
  await cut?.();
  try {
    await pipeline(res, createWriteStream(to));
    return true;
  } catch (e) {
    if (cut === undefined) throw e;
    return false;
  }
}
