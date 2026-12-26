import type { Json, JsonObject } from '@xinu/proto';
import { mailBehind } from '../../src/connectors/mail/source.ts';
import { isOn } from '../../src/connectors/mail/switches.ts';
import type { Automation, Trigger } from '../../src/scheduler/automation.ts';
import type { StillTrue } from '../../src/scheduler/registries.ts';
import {
  type FoundFiring,
  type Look,
  type TriggerSource,
  type Watch,
  findSource,
} from '../../src/scheduler/triggers/port.ts';
import type { MailTest } from './mail-start.ts';
import { inTime } from './mcp-start.ts';

/** Every mail, whoever it is from. */
export const ANY: JsonObject[] = [{ field: 'authenticated', op: 'equals', value: 'false' }];

/** What the owner is told of new mail that has started nothing. */
export const toldOf = (x: MailTest, code = 'mail_in_doubt'): string[] =>
  x
    .cards('notice')
    .filter((c) => c.body['code'] === code)
    .map((c) => c.body['text'] as string);

/**
 * One automation that waits for mail, once the owner has allowed that mail starts work, asked as the watcher of the triggers asks it: what a look gives back and its state
 * are written together or not at all. That this is so is proved where the watcher is (`test/triggers`).
 */
export class MailWatch {
  /** From the moment on in which it is made, as when the owner switches an automation on. */
  state: Json | null;
  readonly got: FoundFiring[] = [];
  readonly watch: Watch;
  readonly #x: MailTest;

  constructor(x: MailTest, account: string, filter: JsonObject[] = ANY, slug = 'on-mail') {
    this.#x = x;
    const id = x.read((r) => mailBehind(r, account)?.id ?? account);
    // Signed once more, it would be another switching on, and what the others wait for is over.
    if (!x.read((r) => isOn(r, id, 'starts_work'))) x.may(id, 'starts_work');
    const trigger = { kind: 'message', account, filter } as unknown as Trigger;
    this.watch = {
      ...{ bot: 'primary', slug, member: 0, trigger, space: 'work' },
      a: { slug, name: `The ${slug}`, trigger } as unknown as Automation,
    };
    this.state = x.read((r) => this.source.begin?.(r, this.watch) ?? null);
  }
  get source(): TriggerSource {
    const source = findSource('message:mail');
    if (source === null) throw new Error('nobody looks for mail');
    return source;
  }
  /** One question, of which nothing is kept. */
  ask(): Promise<Look> {
    this.#x.read((r) => this.source.check?.(r, this.watch));
    return inTime(this.#x, this.source.poll(this.watch, this.state, new AbortController().signal));
  }
  keep({ firings, state }: Look): void {
    this.state = state;
    this.got.push(...firings);
  }
  /** Until there is nothing more. A minute has passed since the last time. */
  async look(): Promise<void> {
    await this.#x.clock.advance(60_000);
    for (let more = true; more;) {
      const found = await this.ask();
      this.keep(found);
      more = found.more === true;
    }
  }
  /** What is left of these right before the work, as the scheduler asks it. */
  confirm(keys = this.got.map((f) => f.key), signal = new AbortController().signal): Promise<StillTrue> {
    const { confirm } = this.source;
    if (confirm === undefined) throw new Error('it asks nobody before the work');
    return inTime(this.#x, confirm.call(this.source, this.watch, keys, signal));
  }
  /** The mails that it was told of, by their ids. */
  ids(): string[] {
    return this.got.map((f) => (f.event as { itemId: string } | undefined)?.itemId ?? '');
  }
}
