import type { CallOutcome } from '@xinu/proto';
import type { Over, Running, Why } from './follow.ts';
import { inTime } from './sheet.ts';
import type { TalkEnd } from './talk/talk.ts';

const WHY: Readonly<Record<Why, string>> = {
  owner: 'You ended it.',
  paused: 'It was ended because everything is paused.',
  stopped: 'It was ended because the bot had to stop on its Mac.',
  dear: 'It would have cost more than you signed for.',
  limit: 'The time that you signed for was over.',
  late: 'The phone service said too late that it had taken the call, so it was hung up.',
};

const MESSAGE: Readonly<Record<TalkEnd['message'], string>> = {
  left: 'A machine took a message, and your name and number are on it.',
  none: 'A machine answered, and no message was left on it.',
  full: 'A machine answered, and it takes no more messages, so none was left on it.',
  unsure: 'A machine answered. Nobody can say whether your name and number are on it.',
};

export interface Came {
  outcome: Extract<CallOutcome, 'done' | 'cut' | 'voicemail' | 'busy' | 'no_answer' | 'failed'>;
  /** In words for the owner, without what was said. */
  words: string;
  /** Whether somebody or something was on the line, so that there is a note of it. */
  isTalk: boolean;
}

/** What came of a call, by what the line says, by who ended it, and by who was there. */
export function cameOf(
  news: Over,
  live: Pick<Running, 'why' | 'isCut'>,
  end: TalkEnd | null,
  way: 'out' | 'in' = 'out',
): Came {
  const { how, seconds } = news;
  if (how === 'busy') return { outcome: how, words: 'The line was busy.', isTalk: false };
  if (how === 'no_answer') return { outcome: how, words: 'Nobody answered.', isTalk: false };
  const why = live.isCut && live.why !== null ? WHY[live.why] : '';
  if (how === 'failed')
    return {
      ...{ outcome: 'failed', isTalk: false },
      words:
        `${way === 'in' ? 'They were gone before anybody spoke with them.' : 'The call did not go through.'} ${why}`.trim(),
    };
  if (end?.isElsewhere != null)
    return {
      ...{ outcome: 'failed', isTalk: false },
      words:
        end.isElsewhere === 'gone'
          ? 'The telephone network says that this number is not in service.'
          : 'They said that it is the wrong number, so nothing was asked.',
    };
  if (end?.isMachine === true)
    return { outcome: 'voicemail', isTalk: true, words: `${MESSAGE[end.message]} ${why}`.trim() };
  const took = inTime(Math.ceil(seconds));
  if (how === 'cut' || live.isCut) {
    const cut = way === 'in' ? 'The call' : 'They answered, and the call';
    return { outcome: 'cut', words: `${cut} was cut off after ${took}. ${why}`.trim(), isTalk: true };
  }
  const words = `${way === 'in' ? '' : 'They answered. '}The call took ${took}.`;
  return { outcome: 'done', words, isTalk: true };
}

/** With what was heard on it, as the voice has put it together. */
export function noteOf(came: Came, heard: string | null): string {
  // A machine says nothing that is worth a sentence.
  const words = came.outcome === 'voicemail' ? '' : (heard ?? '').replace(/\s+/gu, ' ').trim().slice(0, 700);
  return `${came.words}${words === '' ? '' : ` ${words}`}`;
}
