import type { TestContext } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { documentsModule } from '../../../src/documents/module.ts';
import type { JobParts } from '../../../src/file-jobs/job.ts';
import { fileJobsModule } from '../../../src/file-jobs/module.ts';
import { PlainRunner } from '../../documents/support/runner.ts';
import { watch } from '../../documents/support/talk.ts';
import { onPlain } from '../../support/plain-runner.ts';
import { ON_MAC } from '../../support/sandbox-lab.ts';
import type { Turn } from '../../support/scripted-provider/script.ts';
import { typed } from '../../support/temp-store.ts';
import { type WholeDaemon, wholeDaemon } from '../../support/whole-daemon.ts';
import { Desk } from './desk.ts';

export const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });

/** The daemon as `modules.ts` starts it, with a stand-in of Xinu Host at the other end of the channel. */
export async function started(
  t: TestContext,
  turns: Turn[],
  o: {
    kinds?: JobParts['kinds'];
    without?: string[];
    root?: string;
    desk?: Desk;
    lookMs?: number;
    holdMs?: number;
  } = {},
): Promise<WholeDaemon> {
  const { desk = new Desk() } = o;
  const session = (): Json => ({
    ...{ loggedIn: true, onConsole: true, locked: desk.locked, displayOn: !desk.locked },
  });
  const d = await wholeDaemon(t, turns, {
    ...(o.root === undefined ? {} : { root: o.root }),
    ...(o.without === undefined ? {} : { without: o.without }),
    fixtures: { ...desk.fixtures, 'system.session_state': session },
    swap: (m, folder) => {
      desk.root = folder;
      if (m.name === 'documents' && ON_MAC.skip)
        return onPlain((sandbox) => documentsModule({ folder, sandbox }), new PlainRunner());
      // The routes are for the macOS of the host, and this test also runs where there is none.
      if (m.name === 'file-jobs')
        return fileJobsModule({
          folder,
          version: '27.3.0',
          ...(o.holdMs === undefined ? {} : { holdMs: { start: o.holdMs } }),
          ...(o.kinds === undefined ? {} : { kinds: o.kinds }),
          ...(o.lookMs === undefined ? {} : { lookMs: o.lookMs }),
        });
      return m;
    },
  });
  watch(d.script);
  return d;
}

/** The owner sends these files with one message from the phone. Gives its run, which may still be at work. */
export async function sent(
  d: WholeDaemon,
  text: string,
  files: readonly Buffer[],
  names: readonly string[],
): Promise<string> {
  const blocks: JsonObject[] = [];
  for (const [i, bytes] of files.entries()) {
    const kept = await d.phone.raw('POST', '/blobs', new Uint8Array(bytes), {
      headers: { 'content-type': 'application/octet-stream' },
    });
    blocks.push({
      ...{ type: 'attachment', blob: (kept.body as { sha256: string }).sha256, size: bytes.length },
      ...{ name: names[i] ?? '', mediaType: 'application/pdf', inputKind: 'attached' },
    });
  }
  const { runId } = await d.phone.change('POST', `/threads/${await d.thread()}/messages`, {
    blocks: [...typed(text), ...blocks] as unknown as Json,
  });
  return runId as string;
}
