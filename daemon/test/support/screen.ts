import { setTimeout as wait } from 'node:timers/promises';
import type { JsonObject } from '@xinu/proto';
import { textAt } from '../../src/tools/files/parts.ts';
import type { ScriptedDevice } from './scripted-client.ts';

/** What the phone knows of the cards and the runs, from the events that it fetches. */
export function screen(phone: ScriptedDevice) {
  const last = new Map<string, JsonObject>();
  const states = new Map<string, string>();
  const look = async (): Promise<void> => {
    await phone.sync();
    for (const { type, payload } of phone.applied() as unknown as { type: string; payload: JsonObject }[]) {
      if (type === 'run.state') states.set(textAt(payload, 'runId'), textAt(payload, 'state'));
      const card = payload['card'] as JsonObject | undefined;
      if (card !== undefined) last.set(textAt(card, 'id'), card);
    }
  };
  const cards = (kind: string, code?: string): { id: string; body: JsonObject }[] =>
    [...last.values()]
      .filter((c) => c['kind'] === kind)
      .map((c) => ({ id: textAt(c, 'id'), body: c['body'] as JsonObject }))
      .filter((c) => code === undefined || c.body['code'] === code);
  return {
    ...{ cards, states },
    async shows(what: string, fn: () => boolean): Promise<void> {
      const end = performance.now() + 60_000;
      for (await look(); !fn(); await look()) {
        if (performance.now() > end) throw new Error(`the phone never showed ${what}`);
        await wait(50);
      }
    },
  };
}
