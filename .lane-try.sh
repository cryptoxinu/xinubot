set +e
step() { local n=$1; shift; "$@" > $OUT/$n.txt 2>&1; echo "$n $?" >> $OUT/ends.txt; }
(pnpm --filter @xinu/daemon typecheck > $OUT/types.txt 2>&1; echo "types $?" >> $OUT/ends.txt) &
(pnpm exec eslint daemon/src/find daemon/src/tools/find-file daemon/src/connectors/mail daemon/src/connections/files daemon/test/find daemon/test/mail daemon/test/connections/files daemon/test/support daemon/test/helper daemon/src/tools/paths > $OUT/lint.txt 2>&1; echo "lint $?" >> $OUT/ends.txt) &
(step evals_types pnpm --filter @xinu/evals typecheck) &
(step evals_lint pnpm exec eslint evals/src evals/test/tasks daemon/src/attention daemon/src/tools daemon/test/attention daemon/test/runtime/cost.test.ts) &
wait
step k32 bash -c 'cd evals && node --test test/tasks/find.test.ts test/tasks/frame.test.ts test/tasks/mail.test.ts test/tasks/bot-tasks.test.ts test/tasks/web.test.ts'
step costs bash -c 'cd daemon && node --test test/runtime/cost.test.ts test/prompt/prefix.test.ts test/attention/*.test.ts test/tools/*.test.ts test/push/*.test.ts test/backup/set.test.ts test/isolation/apart.test.ts test/isolation/clash.test.ts'
step gen pnpm codegen:check
pnpm test:area find > $OUT/find.txt 2>&1; echo "find $?" >> $OUT/ends.txt
(cd daemon && node --test test/mail/*.test.ts test/connections/files/*.test.ts test/gateway/joined.test.ts test/access/manifest.test.ts test/tools/core-schemas.test.ts test/helper/client.test.ts test/tools/folders.test.ts test/tools/path-guard.test.ts) > $OUT/beside.txt 2>&1; echo "beside $?" >> $OUT/ends.txt
cat > reds.mjs <<'REDS'
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const F = 'daemon/src/find/';
const reds = [
  ['cut', F + 'sources.ts', "if (got === null) return told('timed_out');", "if (got === null) return told('searched');", 'sources', 'find.sources.cut'],
  ['scope', F + 'index-source.ts', '[...new Set([...threadsOf(r, p.contextOf(a.runId)).keys(), a.threadId])]', "[...threadsOf(r, p.contextOf(a.runId)).keys()].slice(0, 0).concat(r.prepare('SELECT id FROM threads').all().map((x) => String(x['id'])))", 'scope', 'find.scope: a chat private'],
  ['changed', F + 'hand.ts', "if (isOther) throw new NotHad('changed', now);", 'void isOther;', 'card', 'find.pick.changed'],
  ['waits', 'daemon/src/engine/waits.ts', "['question', 'files']", "['question']", 'handed', 'daemon.find.work'],
  ['wider', F + 'account-source.ts', '...(isNarrow && words.length > 0 ? [{ words, isWhole: true, isNarrow: false }] : []),', '', 'accounts', 'find.accounts.questions'],
  ['named', F + 'weights.json', '"namedBeforeTold": 1', '"namedBeforeTold": 0', 'rank', 'find.rank.named'],
  ['body', 'daemon/src/connectors/mail/gmail.ts', "{ format: 'full', fields: FACTS }", "{ format: 'full' }", 'accounts', 'find.sources.contract, mail.*google'],
  ['both', F + 'folder-source.ts', '!inner.some((path) => isIn(real, path)) &&', '', 'folders', 'find.sources.contract, folders', 'if (!isOpen(join(folder.path, h.ref))) continue;', ''],
  ['covered', F + 'folder-source.ts', 'if (!got.covered) return null;', '', 'folders', 'find.folders.names'],
  ['away', F + 'folder-source.ts', '...folders.away(a.space).map((f) => awaySource(a, f)),', '', 'folders', 'find.folders.late'],
  ['link', F + 'folder-source.ts', "if (s === null || !s.isFile()) return 'gone';", "if (s === null) return 'gone';", 'folders', 'find.folders.taken'],
  ['muted', 'daemon/src/attention/classes.ts', "AND NOT (c.kind = 'files' AND json_extract(c.body, '$.waits') IS 1)", '', '../attention/less', 'attention.daemon'],
];
for (const [name, file, from, to, test, only, from2, to2] of reds) {
  const was = readFileSync(file, 'utf8');
  if (was.split(from).length !== 2 || (from2 && was.split(from2).length !== 2)) { console.log(`${name}: ANCHOR`); continue; }
  let now = was.replace(from, () => to);
  if (from2) now = now.replace(from2, () => to2);
  writeFileSync(file, now);
  const r = spawnSync('node', ['--test', '--test-timeout=60000', `--test-name-pattern=${only}`, `test/find/${test}.test.ts`], { cwd: 'daemon', encoding: 'utf8' });
  writeFileSync(file, was);
  const why = /(AssertionError|Error)[^\n]*\n?[^\n]*/.exec(r.stdout)?.[0]?.slice(0, 200) ?? '';
  console.log(`${name}: ${r.status === 0 ? 'STAYS GREEN' : 'red'} ${/ℹ pass \d+/.exec(r.stdout)?.[0]} ${/ℹ fail \d+/.exec(r.stdout)?.[0]} ${why.replaceAll('\n', ' ')}`);
}
REDS
node reds.mjs > $OUT/reds.txt 2>&1; rm reds.mjs; cat $OUT/reds.txt
cat $OUT/ends.txt; tail -40 $OUT/types.txt $OUT/evals_types.txt $OUT/gen.txt; tail -30 $OUT/evals_lint.txt; grep -h -E 'tokens of|a search for a document adds|an edit adds|whole' $OUT/*.txt; tail -60 $OUT/lint.txt; grep -E '^(ℹ|✖)' $OUT/find.txt $OUT/beside.txt $OUT/k32.txt $OUT/costs.txt | cut -c1-200
! grep -qv ' 0$' $OUT/ends.txt
