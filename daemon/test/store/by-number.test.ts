import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { byTimeIn } from '../support/by-time.ts';

const ROOT = resolve(import.meta.dirname, '../../..');

/**
 * What came first says the number that the store gives a row: `messages.n`, and the `rowid` of a run, a card or an approval. The clock
 * can be put back, and ids are made of the time, so with either the newest message would be an old one until the clock has
 * caught up.
 *
 * These places go by a time all the same, each with its reason. A new one takes the number, or gets a line here.
 *
 * The look follows a time into a name that it is given (`const at = run.createdAt`). It does not follow one through a field
 * of another object, an argument or an answer of a function, and it knows no table by what a statement calls its columns:
 * whoever hands a time on that way has to ask themselves whether it says what came first.
 */
const BY_TIME: Record<string, Record<string, string>> = {
  'daemon/src/attention/today.ts': {
    'ORDER BY cards.created_at, cards.id': 'a list that a person reads by the day',
  },
  'daemon/src/backup/health.ts': {
    'created_at BETWEEN': 'one card in a span of time, and none from the future counts',
  },
  'daemon/src/backup/let-go.ts': {
    "Number(b['created_at']) - Number(a['created_at'])":
      'only which name a lost file is shown by; a message and a card share no number',
  },
  'daemon/src/bots/delegation/sources.ts': {
    "Number(m['created_at']) >= Number(session?.['started_at'])":
      'a session that was shortened has a time and no number',
  },
  'daemon/src/bots/delegation/module.ts': {
    'id <': 'the next part of a list by the day: of two tasks of one moment, which one was shown already',
  },
  'daemon/src/bots/said-picture.ts': {
    'm.created_at >': 'at most a day before; which one is the newest says the number',
  },
  'daemon/src/bots/space-index.ts': {
    'ORDER BY created_at DESC': 'the day of the last work, as a date to read',
  },
  'daemon/src/capture/correct.ts': {
    'created_at >=':
      'since a line that came with a tap, which has no run; beside it stands the number of one that has',
  },
  'daemon/src/connections/offers.ts': {
    'ORDER BY id': 'all of them are taken, and the order only lists them',
  },
  'daemon/src/desk/health.ts': {
    'created_at >': 'how recently the owner was told that the guest needs more memory',
  },
  'daemon/src/desk/way-out.ts': {
    'created_at >': 'whether a warning has already been shown within the last day',
  },
  'daemon/src/engine/archive.ts': {
    'ended_at <=': 'how old a run is',
    'ORDER BY ended_at': 'the oldest goes first',
  },
  'daemon/src/engine/budget.ts': {
    'created_at >=': 'once in a day or a month',
  },
  'daemon/src/engine/disk.ts': {
    'created_at BETWEEN': 'whether the owner was told within the last week, and none from the future counts',
  },
  'daemon/src/engine/in-question.ts': {
    'c.created_at BETWEEN': 'against answers on cards, which have a time alone',
  },
  'daemon/src/engine/owner-dispatch.ts': {
    'a.undoUntil <= a.createdAt': 'whether this action was due immediately, with no time to undo it',
  },
  'daemon/src/engine/unheard.ts': {
    '>= m.created_at': 'a message and a step share no number; both are of one order',
    'hx.created_at <=': 'as above; which message came later says the number beside it',
  },
  'daemon/src/engine/usage-months.ts': {
    'at < month.from': 'the month in which something was paid',
    'at >= month.to': 'as above',
  },
  'daemon/src/errands/routes.ts': {
    'id <': 'the next page of a list by the day: of two errands of one moment, which one was shown already',
  },
  'daemon/src/finders/look-back.ts': {
    'f.createdAt > since': 'what was noticed since the last morning card, which gives the time of it',
  },
  'daemon/src/finders/repeats.ts': {
    'm.created_at >=':
      'within one hundred days for a calendar pattern; the number picks the last 500 messages',
  },
  'daemon/src/gateway/newcomers.ts': {
    'ORDER BY id': 'all of them are taken, and the order only lists them',
  },
  'daemon/src/gateway/routes/read.ts': {
    'ORDER BY cards.created_at, cards.id': 'a list that a person reads by the day',
  },
  'daemon/src/host/holders.ts': {
    'min(created_at)': 'since when a run may have touched a file, held against the times of the files',
  },
  'daemon/src/house/helped.ts': {
    'ORDER BY id': 'all of them are taken, and the order only lists them',
  },
  'daemon/src/house/media/talk.ts': {
    'created_at >=': 'how long ago something at home was spoken of; which came last says the number',
  },
  'daemon/src/ledger/clients.ts': {
    'created_at >': 'once a day',
  },
  'daemon/src/mcp/extensions/leans.ts': {
    'b.created_at >=': 'the run and the automation were created in different tables with no shared sequence',
  },
  'daemon/src/memory/module.ts': {
    'min(created_at)': 'since when a device had a word, as engine/in-question.ts asks it: by the time',
    'max(ended_at)': 'how long nobody listened',
    'ended_at >': 'a span of days, or since that first word of a device',
    'abs(v.created_at - m.created_at) >': 'how far the two lie apart',
  },
  'daemon/src/memory/pass/pointed.ts': {
    'created_at >=': 'how long ago it may have been; which one it is says the number',
  },
  'daemon/src/memory/pass/turns.ts': {
    'max(created_at)': 'how long a talk has been quiet',
    'created_at <':
      'until a session began or until now, which are times; which message it is says the number',
  },
  'daemon/src/memory/wanted.ts': {
    'created_at >=': 'since a session began, which has a time alone; at worst a proposal is shown once more',
  },
  'daemon/src/policy/changes.ts': {
    'createdAt <= old': 'how long a proposal has waited',
  },
  'daemon/src/policy/flood.ts': {
    'created_at >': 'so many within an hour; which came after the summary says the number',
  },
  'daemon/src/policy/mandates/propose.ts': {
    'created_at >':
      'since a "Not now", which has a time alone; a wrong one asks once more or later, and allows nothing',
    'run.createdAt <= last': 'as above',
  },
  'daemon/src/policy/owner-said.ts': {
    'm.created_at >=': 'at most a day before in the talk; which came first says the number',
  },
  'daemon/src/policy/same-yes.ts': {
    'p.created_at >': 'how often lately the owner said yes; it offers a button and allows nothing',
  },
  'daemon/src/reminders/signals.ts': {
    's.createdAt <= event.startUtc': 'the calendar event must start on or after the reminder was set',
    's.createdAt <= momentOf(at)': 'the departure or arrival must be on or after the reminder was set',
    'x.date > s.createdAt': 'only mail dated after the reminder was set can answer it',
  },
  'daemon/src/restore/transaction.ts': {
    'ORDER BY id': 'all of them are taken, and the order only lists them',
  },
  'daemon/src/scheduler/daily-cap.ts': {
    'created_at >=': 'how many began within one day',
    'created_at <': 'as above',
  },
  'daemon/src/retention/rows.ts': {
    'r.ended_at <': 'how old it is',
  },
  'daemon/src/retention/runs.ts': {
    'ended_at <': 'how old it is',
    'x.ended_at >=': 'how old it is',
    '(ended_at, id) >': 'the next part of the oldest ones',
    'ORDER BY ended_at, id': 'the oldest goes first',
  },
  'daemon/src/runtime/claude-plan/sign-in-cards.ts': {
    'ORDER BY id': 'all of them are taken, and the order only lists them',
  },
  'daemon/src/runtime/context.ts': {
    'm.created_at >=': 'a message and a step share no number; both are of one run, moments apart',
    'c.created_at >=': 'a card shares no number with a step or a message; all are of one run, moments apart',
    'max(created_at)': 'as above',
  },
  'daemon/src/runtime/declined.ts': {
    'ifnull(ended_at, created_at) >=': 'a session has no number; it is only about which model is asked first',
  },
  'daemon/src/runtime/forked.ts': {
    'r.created_at <=': 'beside steps, which have a time alone; after a clock put back all of the talk counts',
  },
  'daemon/src/runtime/input.ts': {
    'm.created_at >=': 'since a session whose steps are gone began, which has a time alone',
    'r.ended_at >=': 'as above',
    '>= m.created_at': 'a message and a step share no number; both are of one run',
  },
  'daemon/src/runtime/plan-leaves.ts': {
    'ORDER BY id': 'the one open sign-in card of the account; the order only makes the pick stable',
  },
  'daemon/src/scheduler/attention.ts': {
    'max(created_at)': 'the hours that a summary was about; what it leaves out is in the inbox all the same',
  },
  'daemon/src/scheduler/away.ts': {
    'runs.ended_at >': 'what came to its end while the owner was away, which is a span of time',
    'runs.ended_at <': 'as above',
  },
  'daemon/src/scheduler/brief.ts': {
    'ORDER BY id': 'all of them are taken, and the order only lists them',
  },
  'daemon/src/scheduler/convert-offer.ts': {
    "s.offerAfter <= Number(last['created_at'])": 'of a proposal, whose answer is kept by the day',
    "Number(runs[0]?.['ended_at']) - Number(runs.at(-1)?.['ended_at'])":
      'over how many days an automation ran',
  },
  'daemon/src/scheduler/delivery.ts': {
    'ORDER BY c.id': 'all of them are taken, and the order only lists them',
  },
  'daemon/src/scheduler/scheduler.ts': {
    'id >': 'of two that are due at one moment either may go first, and it is always the same one',
  },
  'daemon/src/scheduler/reminders.ts': {
    'ORDER BY c.id': 'all of them are taken, and the order only lists them',
  },
  'daemon/src/second-opinion/opinions.ts': {
    'ended_at >=': 'answers since wiring, which has only a time, until the listener starts',
  },
  'daemon/src/skills/learn/collect.ts': {
    'r.created_at >=': 'a span of days, or at most an hour before; which run it is says the number',
  },
  'daemon/src/skills/learn/corrections.ts': {
    'm.created_at >=': 'a span of days',
  },
  'daemon/src/systems/book.ts': {
    'e.at > o.createdAt': 'the time of a market beside that of an order; they share no number',
    'f.at <= o.createdAt': 'the time of a price beside that of an order; they share no number',
  },
  'daemon/src/tasks/teach/said.ts': {
    '> m.created_at': 'when a device was called theirs, which has no number',
    'created_at >': 'at most an hour before; which one it is says the number',
  },
  'daemon/src/tools/files/kept.ts': {
    'x.createdAt > end': 'of a file',
    'ORDER BY id': 'all of them are taken, and the order only lists them',
  },
  'daemon/src/tools/late-yes.ts': {
    'p.endsAt > a.createdAt':
      'whether what it is about had ended when it was asked for, against the time of an event',
  },
  'daemon/src/tools/session-search/index.ts': {
    'm.created_at >=': 'dates that somebody names',
    'm.created_at <': 'dates that somebody names',
  },
  'daemon/src/trackers/contact-times.ts': {
    'at >': 'against a day that the owner has set, or a send of theirs, which have a time alone',
    'ORDER BY at DESC, ref': 'the last contact is the newest mail or meeting, whenever it was read here',
    'ORDER BY at DESC, n DESC': 'as above: whoever was in touch longest ago is let go first',
  },
  'daemon/src/update/aside.ts': {
    'created_at >=': 'since a time that another database gave, whose numbers are its own',
  },
  'daemon/src/vault/earlier.ts': {
    'created_at >': 'at most five minutes before; which one it is says the number',
  },
  'daemon/src/vault/source.ts': {
    'ORDER BY x.thread_id = ?2 DESC, x.created_at DESC, x.id DESC':
      'all of them are gone through; a message and a card share no number',
  },
  'daemon/src/vault/theirs.ts': {
    'created_at >': 'at most an hour before; which one it is says the number',
    'created_at <=': 'before an answer on a card, which has no number',
  },
  'daemon/src/vault/withdraw-rows.ts': {
    'at < this.#o.since': 'against the earliest time of anything that came after a word (`repeatedSince`)',
  },
  'daemon/src/views/routes.ts': {
    'm.created_at >': 'so many taps an hour',
  },
  'daemon/src/ways/earlier.ts': {
    'c.created_at >=': 'how long ago it was',
    'ORDER BY c.created_at DESC': 'only how many are read; which one came last says the number',
  },
  'daemon/src/ways/measure.ts': {
    'c.created_at >=': 'since a week began',
  },
  'daemon/src/ways/signs.ts': {
    'c.created_at >=': 'how long ago it was, as an old act counts less',
    'max(p.created_at)': 'when they signed, for how soon they answer',
    'ORDER BY c.created_at DESC': 'only how many are read; each counts by its age',
    'ORDER BY x.created_at DESC': 'as above',
  },
  'daemon/src/web/history.ts': {
    'min(created_at)': 'where to begin in the audit log, whose numbers no run has',
  },
  'daemon/src/tasks/teach/from-run.ts': {
    'm.created_at >': 'how long ago it was; which came before says the number',
  },
  'daemon/src/web/notices.ts': {
    'created_at >=': 'once a day',
  },
  'evals/src/tasks/play.ts': {
    'ORDER BY id': 'all of them are taken, and the order only lists them',
  },
  'evals/src/tasks/run.ts': {
    'ORDER BY id': 'all of them are taken, and the order only lists them',
  },
  'daemon/src/vault/use/module.ts': {
    'created_at >': 'how recently the owner was told that an item is used often',
  },
};

test('store.by_number: what came first is asked of the number of a message, a run, a card or a yes, and of no time or id', () => {
  const files = globSync(['daemon/src/**/*.ts', 'evals/src/**/*.ts'], { cwd: ROOT }).map((f) =>
    f.replaceAll('\\', '/'),
  );
  assert.ok(files.length > 500, `only ${files.length} files were found`);
  const found = files.flatMap((file) =>
    [...new Set(byTimeIn(file, readFileSync(join(ROOT, file), 'utf8')))].map((what) => `${file}: ${what}`),
  );
  const allowed = Object.entries(BY_TIME).flatMap(([file, places]) =>
    Object.keys(places).map((what) => `${file}: ${what}`),
  );
  assert.deepEqual(
    found.filter((x) => !allowed.includes(x)).toSorted(),
    [],
    'these go by a time or an id: take `n` of a message or `rowid` of a run, a card or a yes, or give the reason in BY_TIME',
  );
  assert.deepEqual(
    allowed.filter((x) => !found.includes(x)).toSorted(),
    [],
    'these are gone, and so goes their reason',
  );
});

test('store.by_number: the look finds each way to go by a time, and nothing where the number is asked', () => {
  const inSql = (sql: string): string[] => byTimeIn('x.ts', `const x = \`${sql}\`;`);
  const wrong: [string, string][] = [
    ['SELECT id FROM messages WHERE thread_id = ? ORDER BY id DESC LIMIT 1', 'ORDER BY id DESC'],
    ['SELECT * FROM runs WHERE ${where} ORDER BY created_at', 'ORDER BY created_at'],
    ["SELECT m.id FROM messages m WHERE m.role = 'bot' ORDER BY m.n, m.id", 'ORDER BY m.n, m.id'],
    ['SELECT max(id) AS id FROM messages WHERE run_id = ?', 'max(id)'],
    ['SELECT 1 FROM runs WHERE thread_id = ? AND id > ?', 'id >'],
    ['SELECT 1 FROM messages m WHERE ? <= m.created_at', '<= m.created_at'],
    ['SELECT 1 FROM runs r WHERE r.created_at BETWEEN ? AND ?', 'r.created_at BETWEEN'],
    ['SELECT 1 FROM runs WHERE ifnull(ended_at, created_at) >= ?', 'ifnull(ended_at, created_at) >='],
    ['SELECT 1 FROM steps s WHERE EXISTS (SELECT 1 FROM messages WHERE id > s.id)', 'id >'],
    ["SELECT id FROM cards WHERE kind = 'question' ORDER BY id DESC LIMIT 1", 'ORDER BY id DESC'],
    ['SELECT x.id FROM (SELECT id FROM messages) x ORDER BY x.id', 'ORDER BY x.id'],
    ['SELECT ref FROM contact_times WHERE space = ? ORDER BY at DESC LIMIT 1', 'ORDER BY at DESC'],
    // A part of a statement, which is put into another one.
    ['AND m.created_at > ${since}', 'm.created_at >'],
    ['AND id < ?', 'id <'],
    ['state = ? AND ? >= id', '>= id'],
    // The id of a run, a message or a card is made of the time in every table.
    ['SELECT 1 FROM steps WHERE run_id < ?', 'run_id <'],
    ['SELECT max(s.message_id) FROM sent s', 'max(s.message_id)'],
    ['AND a.card_id BETWEEN ? AND ?', 'a.card_id BETWEEN'],
    ['run_id < ?', 'run_id <'],
    [
      'SELECT id FROM messages ORDER BY run_id = ? DESC, created_at DESC',
      'ORDER BY run_id = ? DESC, created_at DESC',
    ],
  ];
  for (const [sql, what] of wrong) assert.deepEqual(inSql(sql), [what], sql);
  const right = [
    'SELECT id, created_at FROM messages WHERE id = ? AND id <> ? ORDER BY n DESC LIMIT 1',
    'SELECT id FROM runs WHERE rowid > (SELECT rowid FROM runs WHERE id = ?) ORDER BY rowid',
    'SELECT id FROM steps WHERE run_id IN (SELECT id FROM runs WHERE state = ?) ORDER BY id',
    'SELECT s.id FROM steps s JOIN runs r ON r.id = s.run_id ORDER BY s.id',
    'SELECT c.id FROM cards c WHERE c.state = ? ORDER BY c.rowid DESC LIMIT 1',
    "SELECT id FROM messages WHERE role = 'ORDER BY id'",
    'SELECT id FROM cursors WHERE at > ? ORDER BY at',
    'SELECT id FROM house_log WHERE id > ?',
    'SELECT run_id FROM steps WHERE run_id = ? AND run_id <> ? ORDER BY run_id',
    'SELECT id FROM messages WHERE run_id = ?1 ORDER BY run_id = ?1 DESC, n DESC LIMIT 1',
    'id = ? AND id <> ?',
    'run:<id>:final or card:<id>',
  ];
  for (const sql of right) assert.deepEqual(inSql(sql), [], sql);

  const inCode = (code: string): string[] => byTimeIn('x.ts', code);
  assert.deepEqual(inCode('all.sort((a, b) => a.createdAt - b.createdAt)'), ['a.createdAt - b.createdAt']);
  assert.deepEqual(inCode("if (Number(m['created_at']) > at) go();"), ["Number(m['created_at']) > at"]);
  assert.deepEqual(inCode('const isLater = run.id > other.id;'), ['run.id > other.id']);
  // A time that was given a name first.
  const named: [string, string[]][] = [
    ["const at = Number(row['created_at']); if (at > since) go();", ['at > since']],
    ['const { createdAt: at } = run; const f = () => { return at <= out; };', ['at <= out']],
    ['for (const { createdAt } of runs) if (createdAt < old) go();', ['createdAt < old']],
    // The nearest one of that name counts.
    ['const at = run.createdAt; const f = (at: number) => at > 1;', []],
    ['const at = run.createdAt; { const at = row.n; if (at > since) go(); }', []],
    ['const at = clock.now(); if (at > since) go();', []],
  ];
  for (const [code, what] of named) assert.deepEqual(inCode(code), what, code);
  assert.deepEqual(inCode('const age = now - run.createdAt; const same = run.id === other.id;'), []);
});
