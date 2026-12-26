set +e
echo "== made first"
echo "== codegen"; pnpm codegen 2>&1 | tail -2
git diff --name-only | grep -v lane > "$OUT/generated.txt"; git ls-files -o --exclude-standard | grep -v '^.lane' >> "$OUT/generated.txt"; cat "$OUT/generated.txt"
tar czf "$OUT/generated.tgz" $(cat "$OUT/generated.txt") 
echo "== typecheck"; pnpm typecheck 2>&1 | grep -E "error|Failed" | head -60
echo "== lint"; pnpm lint > "$OUT/lint.txt" 2>&1; echo "lint $?"; grep -vE '^\s*$' "$OUT/lint.txt" | tail -30
for c in codegen:check check:descriptors check:released check:seams check:leaks check:parity check:manifest; do pnpm $c > "$OUT/${c/:/-}.txt" 2>&1; echo "== $c $?"; done
cd daemon
node --test --test-reporter=spec test/house/*.test.ts test/connections/*.test.ts > "$OUT/tests.txt" 2>&1
echo "== tests $?"; sed -n '/failing tests/,$p' "$OUT/tests.txt" | cut -c1-300 | head -100; grep -E "^ℹ (tests|pass|fail|skipped)" "$OUT/tests.txt"
cd ..
cat > "$RUNNER_TEMP/reds.py" <<'P'
import subprocess,sys,os
H='daemon/src/house/'
R=[
 ('other interface',H+'near/send.ts',"if (!o.isFrom(socket.localAddress ?? '', q.interface)) throw new Refused('not_home');","",'near'),
 ('any interface counts',H+'near/judge.ts',"isOwn(read, { [on]: faces[on] })","isOwn(read, faces)",'near'),
 ('upgrade hangs',H+'near/send.ts',"    r.once('upgrade', () => reject(new Refused('not_http')));\n","    let hasNone = true;\n    r.once('upgrade', () => (hasNone = false));\n    if (!hasNone) return;\n",'near'),
 ('any status',H+'near/wire.ts',"isStatus(m['status'])","Number.isSafeInteger(m['status'])",'near'),
 ('no shorter time',H+'near/send.ts',"q.ms ?? MOST_MS","MOST_MS",'near'),
 ('given up goes out',H+'nears.ts',"return aim.signal?.aborted !== true;","return true;",'nears'),
 ('waits though given up',H+'nears.ts',"      signal?.addEventListener('abort', go, { once: true });\n","",'nears'),
 ('mark not asked at the write',H+'nears.ts',"      this.#needIn(aim.mark);\n      return aim","      return aim",'nears'),
 ('left one waits on',H+'nears.ts',"      w.isLeft = true;\n","",'nears'),
 ('no second stop',H+'nears.ts',"      host.stop(at.slot).catch((e: unknown) => log().error('near.stop_failed', e));","      host.stop(at.slot);",'nears'),
 ('time for each',H+'nears.ts',"      await made.ready;\n","      await withDeadline(clock, START_MS, made.ready, away);\n",'nears',"return await withDeadline(clock, START_MS, all, away);","return await all;"),
 ('no longest line',H+'nears.ts',"linesOf(channel.stream, read, { most: MOST_LINE, over });","linesOf(channel.stream, read);\n    void over;",'nears'),
 ('first is room',H+'nears.ts',"a.since - b.since","b.since - a.since",'nears'),
 ('one window',H+'local/finder.ts',"(one !== 'none' && isKnown(one.address))","one !== 'none'",'find'),
 ('families apart',H+'local/finder.ts',"  if (new Set(all.map((x) => `${x.host.toLowerCase()} ${x.port}`)).size > 1) return 'twice';\n","",'find'),
 ('text of another',H+'local/signs.ts',"if (place !== undefined && text !== undefined)","if (place !== undefined)",'find'),
 ('act twice',H+'near-way.ts'," && what === 'question')",")",'near-own'),
 ('no yes asked',H+'near-way.ts',"    if (Object.keys(headers).length > 0) this.#needYes(thing, place);\n","",'near-own'),
 ('pause forgets the looked for',H+'near-way.ts',"    this.#over.get(thing)?.abort();\n","",'near-own'),
 ('not looked for again',H+'near-way.ts',"if (clock.elapsed() - spot.at > FRESH_MS) spot","if (clock.elapsed() < 0) spot",'near-own'),
 ('a no counts not',H+'near-places.ts',"  if (row.no?.to === place && now - row.no.at < NO_MS) return;\n","",'near-own'),
 ('hubs may',H+'heard.ts',"c.isBridge === true || HUBS.has(c.driver)","c.isBridge === undefined && c.key === ''",'near-own'),
 ('not mine may',H+'heard.ts',"not_mine = 1').get","not_mine = 2').get",'near-own'),
 ('kinds may',H+'heard.ts',"!KINDS.includes(c.kind)","c.key === ''",'near-own'),
 ('homes not cleared',H+'house.ts',"    if (!wasElsewhere) return;\n","    if (wasElsewhere || !wasElsewhere) return;\n",'near-own'),
 ('not asked at the signature',H+'describing.ts',"    await this.#saidOf(d);\n","",'near-own'),
 ('pause leaves the program',H+'accounts.ts',"        if (thing !== null) await this.#o.near?.stop(thing);\n","        void thing;\n",'near-own'),
 ('not away',H+'house.ts',"        .filter(isAtHome)\n","        .filter(isHome)\n",'near-own'),
 ('names in slots',H+'describe/run.ts',"namesPlace([decodeURIComponent(pathOf(plain)), put(q.body ?? {}, plain), more])","namesPlace([])",'near-own'),
 ('label of the bot',H+'describe/own.ts',"label: isNear ? KEY_AT_HOME : label","label",'near-own'),
 ('second connector',H+'describe/own.ts',"  if (twin !== undefined)\n","  if (twin === '')\n",'near-own'),
 ('taught though closed',H+'describing.ts',"${isNearOpen ? AT_HOME : ''}","${AT_HOME}",'near-own'),
 ('offered though closed',H+'accounts.ts',"nearOf(d) === null || this.#o.near !== undefined;","nearOf(d) === null || true;",'near-host'),
]
bad=0
ONLY=[x for x in sys.argv[1:] if not x.startswith('--')]
for name,p,a,b,t,*more in R:
    if ONLY and name not in ONLY: continue
    s=open(p).read()
    if more: assert s.count(more[0])==1,name
    if s.count(a)!=1: print('?? RED',name,s.count(a)); bad+=1; continue
    if '--look' in sys.argv: continue
    x=s.replace(a,b)
    open(p,'w').write(x.replace(*more) if more else x)
    r=subprocess.run(['timeout','100','node','--test','--test-reporter=spec','--test-timeout=60000',f'test/house/{t}.test.ts'],cwd='daemon',capture_output=True,text=True).stdout
    red=sorted({l[2:130] for l in r.splitlines() if l.startswith('✖ ') and 'failing' not in l})
    print('== RED' if red else '== STILL GREEN',name,'|',' | '.join(red) or r[-200:],flush=True)
    open(p,'w').write(s)
P
python3 "$RUNNER_TEMP/reds.py" 'time for each' 'not away' 'pause leaves the program' 'no yes asked' 'not asked at the signature'
exit 0
