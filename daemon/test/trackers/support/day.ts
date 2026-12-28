import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import type { Json, JsonObject } from '@xinu/proto';
import { documentsModule } from '../../../src/documents/module.ts';
import { sheetLinksModule } from '../../../src/sheet-links/module.ts';
import { coreShellModule } from '../../../src/tools/shell/module.ts';
import { trackersModule } from '../../../src/trackers/module.ts';
import type { Template } from '../../../src/trackers/types.ts';
import { PlainRunner } from '../../documents/support/runner.ts';
import { sends, watch } from '../../documents/support/talk.ts';
import { onOneDisk } from '../../support/open-folder.ts';
import type { Seen, Turn } from '../../support/scripted-provider/script.ts';
import { typed } from '../../support/temp-store.ts';
import { type WholeDaemon, wholeDaemon } from '../../support/whole-daemon.ts';
import { PIPELINE, withShipped } from './lab.ts';

export interface TrackerDay extends WholeDaemon {
  /** A tracker as the owner edits it. */
  tracker(slug: string, text?: string): void;
  /** The owner sends a file with the phone, and the run rests. Gives its id. */
  gives(threadId: string, text: string, name: string, bytes: Buffer): Promise<string>;
  /** The owner pastes lines under what they typed. */
  pastes(threadId: string, text: string, lines: string): Promise<string>;
  /** The result of the last call of the tracker. */
  told(): JsonObject & { proposals: string[]; undo: string };
  /** A page of a tracker as the phone gets it. */
  page(slug: string): Promise<JsonObject & { rows: Row[]; total: number }>;
  notice(code: string): { id: string; text: string };
  /** The open notices with this code, the newest first. */
  notices(code: string): { id: string; text: string; actions: string[] }[];
  taps(cardId: string, action: string): Promise<JsonObject>;
}
export interface Row {
  id: string;
  rev: number;
  data: JsonObject;
  origin: string;
}

/** The daemon with every part that ships, a scripted model, and a plain child in the place of the sandbox. */
export async function trackerDay(
  t: TestContext,
  turns: Turn[] | ((seen: Seen) => Turn | undefined),
  o: {
    templates?: Template[];
    /** So often a sheet online is asked whether it is another one. */
    asksEveryMs?: number;
  } & Pick<NonNullable<Parameters<typeof wholeDaemon>[2]>, 'root' | 'tools' | 'web' | 'rules'> = {},
): Promise<TrackerDay> {
  const { templates = [], asksEveryMs, ...rest } = o;
  const d = (await wholeDaemon(t, turns, {
    ...rest,
    swap: (m, folder) =>
      m.name === 'documents'
        ? documentsModule({ folder, sandbox: new PlainRunner() })
        : m.name === 'core-shell'
          ? coreShellModule({ folder, canary: () => Promise.resolve([]) })
          : m.name === 'trackers'
            ? trackersModule({ templates: withShipped(templates) })
            : m.name === 'sheet-links' && asksEveryMs !== undefined
              ? sheetLinksModule({ everyMs: asksEveryMs })
              : onOneDisk(m, folder),
  })) as TrackerDay;
  watch(d.script);
  // The first files of `home/` are those of the bots: a tracker before them would keep the first bot from being made.
  for (const part of ['bots', 'documents', 'trackers']) assert.equal(await d.host.need(part), 'ready', part);
  // On a Mac the start clears the folders of the jobs before it. The sandbox stays shut until that is over, which a plain
  // child does not heed: its folder went away under it.
  if (process.platform === 'darwin') {
    const available = (): Promise<boolean> => d.host.port('sandbox').available();
    for (let i = 0; i < 300 && !(await available()); i++) await wait(100);
    assert.ok(await available(), 'the look at the start is over');
  }
  const rests = async (run: string): Promise<string> => {
    assert.equal(await d.settled(run), 'succeeded', d.lines.slice(-8).join(''));
    return run;
  };
  d.tracker = (slug, text = PIPELINE) =>
    d.store.tx((tx) => {
      d.host.port('homeRepo').commitIn(tx, {
        ...{ verb: 'edit', origin: 'owner', actor: { kind: 'system', job: 'test' } },
        files: [{ path: `spaces/personal/trackers/${slug}.yaml`, text }],
      });
    });
  d.gives = async (threadId, text, name, bytes) => rests(await sends(d.phone, threadId, text, name, bytes));
  d.pastes = async (threadId, text, lines) => {
    const blocks = [...typed(text), { type: 'text', text: lines, inputKind: 'pasted' }] as unknown as Json;
    const { runId } = await d.phone.change('POST', `/threads/${threadId}/messages`, { blocks });
    return rests(runId as string);
  };
  d.told = () => {
    const [step] = d.rows(
      "SELECT result_blob FROM steps WHERE kind = 'tool' AND result_blob IS NOT NULL ORDER BY id DESC",
    );
    const bytes = d.host.port('blobs').readNow(String(step?.['result_blob']));
    const { result } = JSON.parse(new TextDecoder().decode(bytes ?? undefined)) as {
      result: { content: { text: string }[] };
    };
    const text = result.content[0]?.text ?? '';
    try {
      return JSON.parse(text) as ReturnType<TrackerDay['told']>;
    } catch {
      return assert.fail(text);
    }
  };
  d.page = async (slug) => (await d.phone.call('GET', `/trackers/personal/${slug}`)) as never;
  d.notices = (code) =>
    d
      .rows(
        `SELECT id, body FROM cards WHERE kind = 'notice' AND state = 'open' AND json_extract(body, '$.code') = ?
         ORDER BY id DESC`,
        code,
      )
      .map(({ id, body }) => {
        const { text, actions } = JSON.parse(String(body)) as { text: string; actions: string[] };
        return { id: String(id), text, actions };
      });
  d.notice = (code) => d.notices(code)[0] ?? assert.fail(`no notice ${code}`);
  d.taps = (cardId, action) => d.phone.change('POST', `/cards/${cardId}/answer`, { answer: { action } });
  return d;
}
