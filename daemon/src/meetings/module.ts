import type { Labels } from '@xinu/proto';
import { findRun } from '../engine/rows.ts';
import { ownerZone } from '../engine/zone.ts';
import type { DaemonModule } from '../host.ts';
import { registerFacts } from '../policy/index.ts';
import { clockLine } from '../prompt/volatile.ts';
import { promptPart } from '../prompt/parts.ts';
import { registerLinks } from '../web/address-record.ts';
import { mountMeetings } from './routes.ts';
import { type Meeting, newestIn, orderedIn } from './rows.ts';
import { Meetings } from './service.ts';
import { MEETING_TOOL, meetingTool } from './tool.ts';

const NONE: Labels = { spaces: [], private: false, untrusted: false, privateSources: [] };

/**
 * The notes of a meeting (W8). A Mac of the owner listens and writes down what is said; here its lines are kept, and the
 * bot of the talk makes the notes of them in a run like any other, so that goes on when the app is closed.
 */
export function meetingsModule(): DaemonModule {
  return {
    ...{ name: 'meetings', core: false },
    requires: ['toolRegistry', 'meetingMacs', 'engine'],
    wire(h) {
      const macs = () => h.port('meetingMacs');
      const meetings = new Meetings(h, macs);
      mountMeetings(meetings);
      h.extend('meetingMacs', (m) =>
        m.watch({ back: (mac) => meetings.back(mac), away: (mac) => meetings.away(mac) }),
      );
      h.extend('toolRegistry', (r) => r.register(meetingTool({ store: () => h.store, macs })));
      registerFacts(MEETING_TOOL, '*', []);
      // Somebody may say an address there. It opens no page, and nobody vouches for it.
      registerLinks(MEETING_TOOL, () => [], { opens: false });
      promptPart(
        'volatile',
        ({ runId }) => {
          const meeting = h.store.readTx((r) => {
            const run = findRun(r, runId);
            if (run === null) return '';
            // Those that this run was told to write come first, whatever has begun in this talk since.
            const orders = orderedIn(r, runId);
            const mine = orders.filter((o) => !o.isDone).map((o) => o.meeting);
            const newest = newestIn(r, run.threadId);
            const zone = ownerZone(r);
            const isElse = newest !== null && !orders.some((o) => o.meeting.id === newest.id);
            return [...mine.map((m) => overLine(m, zone)), ...(isElse ? [lineOf(newest, zone)] : [])]
              .filter((line) => line !== '')
              .join('\n');
          });
          return Promise.resolve({ meeting, labels: NONE });
        },
        ['meeting'],
      );
    },
  };
}

/** What the bot knows before each message of a talk whose meeting goes on, or has no notes yet. Code wrote every word. */
function lineOf(m: Meeting, zone: string): string {
  if (m.state === 'written') return '';
  const since = sinceOf(m, zone);
  return m.state === 'taking'
    ? `The owner's Mac takes notes of a meeting for this talk since ${since}; ${m.lines} lines until now. What the owner says here meanwhile can be an instruction for its notes: keep to it when you write them, and answer in one short line. \`${MEETING_TOOL}.read\` gives what was said until now. The notes are written once it is over, which a message here says.`
    : overLine(m, zone);
}
const sinceOf = (m: Meeting, zone: string): string => clockLine(m.startedAt, zone).replace(/^Now: /, '');
const overLine = (m: Meeting, zone: string): string =>
  `The meeting ${m.id} that began ${sinceOf(m, zone)} is over, and its notes ${m.notes === undefined ? 'are not written yet' : 'lack what has come in since'}: \`${MEETING_TOOL}.read\`, then \`${MEETING_TOOL}.write_up\`, both with this id. What the owner said in this talk about it holds for them.`;
