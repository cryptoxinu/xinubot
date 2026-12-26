/**
 * The program of the reader as a test plays it: it answers on the socket in its first argument as llama-server does. It
 * writes to the file in its second argument how it was started and what it was asked, one line of JSON each. The third
 * says what is wrong with it: it `ends`, or once it is warm it `fails` or `hangs` at each
 * question.
 */
import { appendFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { endWithParent } from './orphan.ts';

endWithParent();

const [socket = '', notes = '', how = ''] = process.argv.slice(2);
const note = (x: object): void => appendFileSync(notes, `${JSON.stringify(x)}\n`);
note({ started: process.pid, args: process.argv.slice(2), env: Object.keys(process.env) });
if (how === 'ends') process.exit(3);

createServer((q, a) => {
  let body = '';
  q.setEncoding('utf8').on('data', (part: string) => (body += part));
  q.on('end', () => {
    if (q.url === '/health') return void a.end('{}');
    const { messages, logprobs, id_slot } = JSON.parse(body) as {
      messages: { role: string; content: string }[];
      logprobs?: boolean;
      id_slot: number;
    };
    const asked = messages.at(-1)?.content ?? '';
    note({ asked, slot: id_slot });
    const isWarm = !asked.startsWith('Message: .');
    if (how === 'fails' && isWarm) return void a.writeHead(500).end(asked);
    if (how === 'hangs' && isWarm) return;
    const top_logprobs = [
      { token: 'yes', logprob: Math.log(0.3) },
      { token: ' No', logprob: Math.log(0.1) },
      { token: 'maybe', logprob: Math.log(0.5) },
    ];
    a.end(
      JSON.stringify({
        choices: [
          logprobs === true
            ? { message: { content: 'yes' }, logprobs: { content: [{ top_logprobs }] } }
            : { message: { content: `the answer to ${asked}` } },
        ],
      }),
    );
  });
}).listen(socket);
