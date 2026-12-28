import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { TextConnector } from '../../src/connectors/apple-messages/connector.ts';
import type { AccountWork } from '../../src/connectors/shared/account-work.ts';
import { masker } from '../../src/connectors/shared/mask.ts';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';
import type { Store } from '../../src/store/index.ts';
import { InventedTexts } from './fake-texts.ts';
import { peopleStart } from './people-start.ts';

/** The parts of the connector on a real store, with invented texts and nothing else of the daemon. Its space is `work`. */
export async function textParts(t: TestContext) {
  const { p, make, says } = await peopleStart(t);
  const texts = new InventedTexts();
  texts.now = () => p.clock.now();
  const connection = { service: 'apple_messages', inForce: 1, since: 0, deadlines: [] };
  p.tx(
    (x) =>
      void x
        .prepare('UPDATE accounts SET config = ? WHERE id = ?')
        .run([JSON.stringify({ connection }), p.texts]),
  );
  const store = (): Store => p.f.store ?? assert.fail('there is no store');
  const helper = () => texts.helper;
  const work = { at: (_: unknown, ask: () => unknown) => ask() } as unknown as AccountWork;
  const connector = new TextConnector({ store, helper, work });
  const mask = masker(new PatternRedactor());
  return { p, make, says, texts, helper, store, connector, mask, account: p.texts, clock: p.clock };
}
export type TextParts = Awaited<ReturnType<typeof textParts>>;
