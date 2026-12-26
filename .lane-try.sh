export PART='2 3'
cat > $RUNNER_TEMP/reds.mjs <<'J'
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
const T = 'daemon/src/scheduler/triggers/';
const reds = [
  ['the module is not there', 'daemon/src/modules.ts', /^.*\{ module: triggersModule\(.*$/m, '', 'daemon.test.ts', 'daemon.triggers:'],
  ['the state in a transaction of its own', T + 'watcher.ts', "    store.tx((t) => this.#moved(t, row, found));", "    store.tx((t) => patchWatched(t, row, { state: found.state, nextAt: null, failures: 0 }));\n    row = { ...row, state: JSON.stringify(found.state) };\n    FAULT: fault('amid_watch_move');\n    store.tx((t) => this.#moved(t, row, found));", 'cursor.test.ts', 'cursor.one'],
  ['begin forgets who has no time', T + 'watcher.ts', 'for (const place of store.readTx(withoutTime)) this.#told.add(place);', 'store.readTx(withoutTime);', 'sources.test.ts', 'watch.place'],
  ['the account of a registered source is not seen', 'daemon/src/scheduler/automation.ts', "if (t.kind !== 'event_source' || t.source.type !== 'registered') return null;", "if (t.kind !== 'event_source' || t.source.type !== 'registered' || t.cooldown >= 0) return null;", 'sources.test.ts', 'source.account'],
  ['nobody waits for the service', 'daemon/src/scheduler/registries.ts', "const now = await parts.confirm(id, a, fired, signal);", "void parts.confirm(id, a, fired, signal).catch(() => undefined);\n  const now = { keys: fired };", 'sources.test.ts', 'source.confirm'],
  ['what nobody knows starts all the same', 'daemon/src/scheduler/works.ts', "    return null;\n  } finally {", "    return { keys, isGone: false };\n  } finally {", 'sources.test.ts', 'source.confirm'],
  ['no limit for the service', 'daemon/src/scheduler/works.ts', 'const CONFIRM_MS = 30_000;', 'const CONFIRM_MS = 30_000_000;', 'sources.test.ts', 'source.confirm: while'],
  ['the service is asked without its account', T + 'kinds.ts', "if (isWithoutAccount(r, w))\n", "if (isWithoutAccount(r, w) && signal.aborted)\n", 'sources.test.ts', 'source.confirm: without'],
  ['a call that was taken comes too late', 'daemon/src/scheduler/scheduler.ts', "!isKept(a.trigger) && now", "now", 'webhook.test.ts', 'webhook.accepted'],
  ['no second look at what still holds', T + 'kinds.ts', 'source?.recheck?.(r, w, own, when) ?? { keys: own }', '((_: unknown) => ({ keys: own }) as StillTrue)(source)', 'sources.test.ts', 'source.registered|tracker.current'],
  ['no chain is looked at', T + 'chain.ts', 'chain.length >= LONGEST || chain.includes(nameOf(id))', 'chain.length > 99 && chain.includes(nameOf(id))', 'bot.test.ts', 'bot.no_loops'],
  ['the labels are those of the source', T + 'kinds.ts', 'if (OURS.includes(name)) return given;', 'if (name !== null) return given;', 'sources.test.ts', 'events.labels'],
  ['nobody counts failures', T + 'watcher.ts', 'const failures = row.failures + 1;', 'const failures = 1;', 'sources.test.ts', 'watch.failures'],
  ['a slow source is waited for', T + 'watcher.ts', 'const LOOK_MS = MINUTE;', 'const LOOK_MS = 9999 * MINUTE;', 'sources.test.ts', 'watch.late'],
  ['no cooldown', T + 'event.ts', 'if (firedAt !== undefined && now < firedAt + cooldown * MINUTE) {', 'if (firedAt !== undefined && now < firedAt) {', 'event.test.ts', 'event_source.cooldown'],
  ['a page that is not read counts as empty', T + 'event.ts', "throw unread('nothing on the page fits the selector');", "return { text: '', items: [], beside };", 'event.test.ts', 'event_source'],
  ['its own files start it', T + 'file.ts', '...(run === null ? {} : { byRun: run }),', '...(run === null ? {} : {}),', 'file.test.ts', 'file.own'],
  ['no quiet seconds', T + 'file.ts', 'if (Math.abs(now - at) < QUIET_MS) return answer([], was);', '', 'file.test.ts', 'file.places'],
  ['no site is asked whether it wants that', 'daemon/src/tools/schedule/index.ts', "=== 'disallowed')", "=== ('never' as string))", 'watch-asked.test.ts', 'watch.owner_named'],
  ['any signature will do', T + 'hooks.ts', 'if (!timingSafeEqual(own, head.signature) || key === null) return NOT_ACCEPTED;', 'if (timingSafeEqual(own, own) && key === null) return NOT_ACCEPTED;', 'webhook.test.ts', 'one answer'],
  ['no time is looked at', T + 'hooks.ts', 'if (Math.abs(now - Number(timestamp) * 1000) > LEEWAY_MS) return null;', '', 'webhook.test.ts', 'one answer'],
  ['a repeat is not known', T + 'hooks.ts', 'if (before !== null) return before;', "if (before !== null) delivery = `${delivery}-again`;", 'webhook.test.ts', 'webhook.attacks'],
  ['a key goes to whoever has the name', T + 'hooks.ts', '|| own === null || !isSame(w, own)) return', ') return', 'webhook.test.ts', 'one_name'],
  ['no limit in a minute', T + 'hooks.ts', 'if (n >= MOST_A_MINUTE) return TOO_MANY;', 'if (n < 0) return TOO_MANY;', 'webhook.test.ts', 'flood'],
  ['the door does not wait', T + 'hook-door.ts', 'server.maxConnections = MOST_AT_ONCE;', 'await new Promise((r) => setTimeout(r, 1500));\n    server.maxConnections = MOST_AT_ONCE;', 'webhook-daemon.test.ts', 'webhook.key_made', T + 'hook-door.ts', '    await this.#turn;\n', ''],
];
const [part, parts] = (process.env.PART ?? '0 1').split(' ').map(Number);
const mine = reds.filter((_, i) => i % parts === part);
let odd = 0;
const change = (file, from, to) => {
  const s = readFileSync(file, 'utf8');
  const hits = typeof from === 'string' ? s.split(from).length - 1 : (s.match(new RegExp(from.source, 'gm')) ?? []).length;
  if (hits !== 1) throw new Error(`${file}: ${hits} places`);
  writeFileSync(file, s.replace(from, () => to));
};
for (const [name, file, from, to, test, pattern, file2, from2, to2] of mine) {
  console.log(`\n=== ${name}`);
  try {
    change(file, from, to);
    if (file2) change(file2, from2, to2);
    console.log(execFileSync('git', ['diff', '--stat'], { encoding: 'utf8' }).trim());
    const r = spawnSync(process.execPath, ['--test', '--test-timeout=300000', `--test-name-pattern=${pattern}`, `test/triggers/${test}`], { cwd: 'daemon', encoding: 'utf8' });
    const out = r.stdout + r.stderr;
    const at = out.indexOf('failing tests:');
    const lines = out.slice(at < 0 ? 0 : at).split('\n').filter((l) => l.trim() !== '');
    console.log(r.status === 0 ? '!!! STAYED GREEN' : 'RED');
    console.log(/ℹ tests \d+/.exec(out)?.[0], /ℹ fail \d+/.exec(out)?.[0]);
    if (r.status === 0) odd++;
    else console.log(lines.slice(0, 24).map((l) => l.slice(0, 200)).join('\n'));
  } catch (e) { odd++; console.log('!!! ' + e.message); }
  execFileSync('git', ['checkout', '--', 'daemon']);
}
console.log(`\n${mine.length} of ${reds.length} taken out, ${odd} odd`);
process.exit(odd);
J
node $RUNNER_TEMP/reds.mjs
