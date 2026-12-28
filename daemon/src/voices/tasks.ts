import type { Channel, Task } from './types.ts';

/** How a message looks in a channel. Data only: a channel that is not here is written like a text. */
interface Shape {
  first: Task;
  reply: Task;
  /** A first message there always opens a thread, and one with a subject writes it. */
  opens: boolean;
  subject: boolean;
  /** Whether a message there begins with a greeting and ends with a sign-off at all. */
  ends: boolean;
  /** Between the greeting, the text and the end. */
  apart: string;
  /** Without anything to measure. */
  words: number;
}
const SHAPES: Readonly<Record<Channel, Shape>> = {
  mail: {
    ...{ first: 'mail-new', reply: 'mail-reply', opens: true, subject: true },
    ...{ ends: true, apart: '\n\n', words: 60 },
  },
  slack: {
    ...{ first: 'slack-post', reply: 'slack-reply', opens: true, subject: false },
    ...{ ends: true, apart: '\n', words: 25 },
  },
};
export const shapeOf = (channel: Channel): Shape =>
  SHAPES[channel] ?? {
    ...{ first: channel, reply: channel, opens: false, subject: false },
    // Nobody is greeted in a post.
    ...{ ends: channel !== 'x', apart: '\n', words: 25 },
  };
