import type { TestContext } from 'node:test';
import type { InputEvent } from '@xinu/proto';
import { press, typed } from './computer-lab.ts';
import { Line, type playedComputer } from './computer-line.ts';
import { until } from './scripted-client.ts';
import type { WholeDaemon } from './whole-daemon.ts';

/** The owner in front of a computer that a test plays, over the real socket, while they show how they do something. */
export interface Showing {
  line: Line;
  /** Presses a field and types into it. */
  fills(label: string, text: string, more?: { secret?: true; origin?: string }): Promise<void>;
  presses(label: string): Promise<void>;
  key(code: string): Promise<void>;
  /** "Stop" in the bar of the recording. */
  stops(): void;
}
const ALL = { x: 0, y: 0, width: 100, height: 100 };

export async function showing(
  t: TestContext,
  d: Pick<WholeDaemon, 'phone'>,
  played: ReturnType<typeof playedComputer>,
  { origin, record = true, takeId = 'take-1' }: { origin: string; record?: boolean; takeId?: string },
): Promise<Showing> {
  const source = played.source();
  const page = source.at();
  page.origin = origin;
  const line = new Line(t, d.phone);
  await until(() => line.last('control') !== undefined, 'the first word');
  line.say({ kind: 'want', maxEdge: 1280, fps: 10, kbps: 5000 });
  await until(() => source.open.size > 0, 'a capture');
  line.take(takeId, record);
  await line.holds('owner');
  // Code reads the site of the page from the picture that was shown last.
  const before = line.pictures.length;
  await until(() => source.paint('a page') > 0 && line.pictures.length > before, 'a picture');
  let seq = 0;
  const does = async (...events: InputEvent[]): Promise<void> => {
    seq += 1;
    const now = seq;
    const gen = line.last('control')?.control.gen ?? 0;
    line.say({ kind: 'input', batch: { gen, takeId, seq: now, frame: 1, events } });
    await until(() => (line.last('input_answer')?.answer.applied ?? 0) >= now, `the act ${now}`);
  };
  return {
    line,
    async fills(label, text, more = {}) {
      page.fields = [{ ...ALL, role: 'textbox', label, ...more }];
      await does(...press(5, 5));
      await does(typed(text));
    },
    async presses(label) {
      page.fields = [{ ...ALL, role: 'button', label }];
      await does(...press(5, 5));
    },
    key: (code) => does({ kind: 'key', code, down: true }, { kind: 'key', code, down: false }),
    stops: () => {
      line.say({ kind: 'record_stop' });
    },
  };
}
