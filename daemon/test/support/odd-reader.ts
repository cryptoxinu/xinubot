/** A program in the place of the one that reads pages, which a page has taken over. What it does stands in the address. */
export {};
const say = (o: object): string => `${JSON.stringify(o)}\n`;
const read = (id: string, title: string): string =>
  say({ id, read: { title, site: '', text: '', scripts: 0, payers: false } });

process.stdout.write(say({ ready: true }));
let kept = Buffer.alloc(0);
let before = '';
let isLate = false;
for await (const chunk of process.stdin) {
  kept = Buffer.concat([kept, chunk as Buffer]);
  const at = kept.indexOf(10);
  if (at < 0) continue;
  const job = JSON.parse(kept.subarray(0, at).toString()) as { id: string; size: number; url: string };
  if (kept.length < at + 1 + job.size) continue;
  kept = Buffer.alloc(0);
  const does = new URL(job.url).pathname.slice(1);
  // The answer to the page before comes when the next one is asked for.
  if (isLate) process.stdout.write(read(before, 'of the page before'));
  isLate = does === 'late';
  before = job.id;
  if (does === 'never') continue;
  if (does === 'flood') process.stdout.write('x'.repeat(17 * 1024 ** 2));
  else
    process.stdout.write(read(job.id, does) + (does === 'twice' ? read(job.id, 'of the page before') : ''));
  if (does === 'rest') setImmediate(() => process.stdout.write(read(job.id, 'of the page before')));
}
