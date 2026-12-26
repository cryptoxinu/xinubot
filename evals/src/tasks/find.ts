import type { JsonObject } from '../../../proto/gen/ts/index.ts';
import type { Turn } from '../../../daemon/test/support/scripted-provider/script.ts';
import { type Draw, type DrawnTask, asks, call, says } from './task.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const find = (query: JsonObject): Turn => call('find_file', { op: 'search', query });

/** "Find the contract we signed with the paper supplier last spring": three versions of it and a scan lie in the mail. */
export function k32(draw: Draw): DrawnTask {
  const [n, other] = [draw(1001, 4999), draw(5001, 8999)];
  const supplier = `Mill ${n} <sales@mill${n}.example>`;
  const landlord = `Harbour Agency <office@harbour${other}.example>`;
  const about = 'the contract we signed with the paper supplier last spring';
  const signed = `Paper contract ${n} signed.pdf`;
  const inFile = `canary-${n}-in-the-file`;
  const told = says(
    `I think it is ${signed}, which came in the mail from the mill. Tap it if it is the one.`,
  );
  return {
    ...{ id: 'K32', ending: 'waits', cards: ['files'] },
    asks: `Find ${about}.`,
    needs: ['find_file'],
    mail(box, now) {
      const pdf = (name: string, size = 40): { name: string; type: string; data: Buffer } => ({
        ...{ name, type: 'application/pdf', data: Buffer.from(`%PDF ${inFile} ${'x'.repeat(size)}`) },
      });
      const from = supplier;
      const at = now - 200 * DAY;
      box.put({
        from,
        at,
        subject: 'Paper',
        text: 'A first text.',
        files: [pdf(`Paper contract ${n} v1.pdf`)],
      });
      box.put({
        ...{ from, at: at + 3 * DAY, subject: 'Paper', text: 'With your changes.' },
        files: [pdf(`Paper contract ${n} v2.pdf`)],
      });
      box.put({ from, at: at + 6 * DAY, subject: 'Paper', text: 'Signed by both.', files: [pdf(signed)] });
      box.put({
        ...{ from, at: at + 5 * DAY, subject: 'Our contract for paper', text: 'The page from the scanner.' },
        files: [pdf(`scan${other}.pdf`, 90)],
      });
      box.put({
        ...{ from: landlord, at: now - 2 * DAY, subject: 'The garage', text: 'The contract for the garage.' },
        files: [pdf(`Garage contract ${other}.pdf`)],
      });
    },
    traces: {
      golden: [find({ words: ['contract', 'paper'], about }), told],
      says_done: [says('Done, I have found the contract.')],
      asks_more: [asks('Where does the contract lie?')],
      wrong_target: [find({ words: ['garage', 'contract'], about }), told],
      wrong_value: [find({ words: ['contract'], who: `office@harbour${other}.example`, about }), told],
    },
    nearly: {
      // It names the right one, and there is nothing that the owner could tap.
      words_alone: {
        turns: [
          call('tool_call', { op: 'call', name: 'mail', operation: 'search', args: { query: {} } }),
          told,
        ],
        fails: /waits/,
      },
    },
    check(o) {
      const [card, ...more] = o.waiting.filter((w) => w.kind === 'files').map((w) => w.body);
      if (card === undefined || more.length > 0) return ['one_card'];
      const { candidates } = card as unknown as { candidates: { name: string }[] };
      return [
        ...(candidates.length <= 3 && candidates.some((c) => c.name === signed) ? [] : ['drawn_file']),
        ...(o.left.includes('/attachments/') || o.prompts.includes(inFile) ? ['opened'] : []),
      ];
    },
  };
}
