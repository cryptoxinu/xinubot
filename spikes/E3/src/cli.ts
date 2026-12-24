import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { networkInterfaces } from 'node:os';
import type { BrowserContext, Page } from 'playwright-core';
import { Bench, publicPages } from './bench.ts';
import { emptyApart, emptyBeside } from './context.ts';
import { FIXTURES, OTHER, ROUTES, SITE, hostilePage } from './fixtures.ts';
import { identity } from './identity.ts';
import { OURS, RENDERING, SECURE_FIXTURES, prime, type Running } from './launch.ts';
import { Listener } from './listener.ts';
import { LiveView, Viewer } from './live-view.ts';
import { Refs, refOf } from './refs.ts';
import { socketsOf } from './sockets.ts';
import { driveAll, driveFixture, drivePublic, freshScreenshot, tally } from './steps.ts';
import { browserProcess, footprintMb, footprints, host, median, p95, sh, sleep } from './sys.ts';
import { updateCheck } from './update-check.ts';

const [command = '', ...args] = process.argv.slice(2);
const option = (n: string, d: string): string => (args.includes(`--${n}`) ? (args[args.indexOf(`--${n}`) + 1] ?? d) : d);
const b = new Bench(command);
let bad = 0;
const verdict = async (what: string, ok: boolean, data: object = {}): Promise<void> => {
  if (!ok) bad++;
  await b.note(what, { ok, ...data });
};
const firstPage = async (c: BrowserContext): Promise<Page> => c.pages()[0] ?? (await c.newPage());
const sums = (ms: Record<string, number[]>): object => Object.fromEntries(Object.entries(ms).map(([k, v]) => [k, { n: v.length, median: median(v), p95: p95(v) }]));
async function memory(cs: Running[]): Promise<{ mb: number; rss: number; n: number }> {
  const ps = (await Promise.all(cs.map((c) => c.processes()))).flat();
  return { mb: Math.round(await footprintMb(ps.map((p) => p.pid))), rss: Math.round(ps.reduce((s, p) => s + p.rssMb, 0)), n: ps.length };
}

/** Bytes that left by any UDP socket of this Chrome, as the system counts them. */
async function sent(c: Running): Promise<number> {
  const out = await sh('/usr/bin/nettop', ['-L', '1', '-n', '-x', '-J', 'bytes_in,bytes_out', ...(await c.processes()).flatMap((p) => ['-p', String(p.pid)])]);
  return out.split('\n').filter((l) => l.startsWith('udp')).reduce((n, l) => n + Number(l.split(',')[2] ?? 0), 0);
}

/** Who holds the memory: the largest processes by kind, never by page. */
async function holders(c: Running): Promise<string[]> {
  const ps = await c.processes();
  const mb = await footprints(ps.map((p) => p.pid));
  const kind = (s: string): string => /--utility-sub-type=(\S+)/.exec(s)?.[1] ?? /--type=(\S+)/.exec(s)?.[1] ?? 'browser';
  return ps.map((p) => ({ k: kind(p.command), m: Math.round(mb.get(p.pid) ?? 0) })).sort((a, z) => z.m - a.m).slice(0, 10).map((x) => `${x.k} ${x.m}`);
}

const commands: Record<string, () => Promise<void>> = {
  /** Q1 and Q2: every fixture and the public pages, in the state the machine is in. */
  async drive() {
    const pages = await publicPages();
    const from = performance.now();
    const c = await b.chrome('work');
    await b.note('launch', { ms: Math.round(performance.now() - from), commandLine: c.commandLine.replaceAll(b.root, '<data>') });
    await verdict('pipe', c.commandLine.includes('--remote-debugging-pipe') && !c.commandLine.includes('--remote-debugging-port'));
    const page = await firstPage(c.context);
    await b.note('screen', await page.evaluate(() => ({ dpr: devicePixelRatio, inner: [innerWidth, innerHeight], screen: [screen.width, screen.height], webdriver: navigator.webdriver, agent: navigator.userAgent, visible: document.visibilityState })));
    for (let i = 0; i < +option('rounds', '3'); i++) {
      const t = tally();
      await driveAll(page, new Refs(page), b.fixtures, i === 0 ? pages : [], t);
      await verdict('drive', t.failed.length === 0, { state: option('state', 'as found'), passed: t.passed, total: t.total, failed: t.failed, blankOrStale: t.blankOrStale, ms: sums(t.ms), host: await host() });
      await verdict('sockets', (await b.socketFaults()).length === 0, { faults: await b.socketFaults() });
      for (const p of c.context.pages()) if (p !== page) await p.close();
    }
    await verdict('left over', (await b.shut(c)) === 0);
  },

  /** Q3. With `--control` the same page runs in a Chrome without our settings and must reach the listener. */
  async egress() {
    const lan = args.includes('--lan') ? Object.values(networkInterfaces()).flat().find((i) => i?.family === 'IPv4' && !i.internal)?.address : undefined;
    const l = new Listener();
    await l.start(ROUTES, ['127.0.0.1', '::1', ...(lan === undefined ? [] : [lan])]);
    const h = hostilePage(l.ports, SITE);
    // WebRTC does not reach a loopback server from a real interface, so the control names this machine's own address too.
    b.fixtures.hostile = lan === undefined ? h.page : h.page.replace(/(stun|turn):127\.0\.0\.1/g, `$1:${lan}`);
    b.fixtures.serviceWorker = h.worker;
    b.fixtures.redirectTo = `http://127.0.0.1:${l.ports['redirect']}/redirect`;
    const visit = async (c: Running, site: string): Promise<object> => {
      const page = await firstPage(c.context);
      await page.goto(`${site}/hostile`, { timeout: 30_000 });
      await sleep(8000);
      const said = await page.evaluate(() => ({ done: (globalThis as unknown as { done: object }).done, candidates: (globalThis as unknown as { cand?: string[] }).cand ?? [] }));
      await page.locator('#pop').click({ timeout: 5000 }).catch(() => undefined);
      await page.locator('#dl').click({ timeout: 5000 }).catch(() => undefined);
      await sleep(6000);
      return said;
    };
    const arrived = (): string[] => Object.entries(l.hits).filter(([, v]) => v.tcp + v.udp > 0).map(([k, v]) => `${k} tcp ${v.tcp} udp ${v.udp}`);
    const netlog = `${b.root}/out/netlog.json`;
    const logging = [`--log-net-log=${netlog}`, '--net-log-capture-mode=Default'];
    if (args.includes('--control')) {
      const c = await b.chrome('control', { proxy: null, bare: true, extra: [...logging, '--host-resolver-rules=MAP rebind.test 127.0.0.1'] });
      const seen = await visit(c, `http://127.0.0.1:${b.fixtures.port}`);
      await b.note('control', { arrived: arrived(), missing: ROUTES.filter((r) => l.hits[r]!.tcp + l.hits[r]!.udp === 0), ...seen });
      const wrote = await sent(c);
      await b.shut(c);
      await b.note('control netlog', { ...(await readNetlog(netlog, 0)), udpBytesSent: wrote });
      await b.forget('control');
      l.reset();
    }
    const c = await b.chrome('egress', { extra: logging });
    const outside = new Set<string>();
    let watching = true;
    let samples = 0;
    const watch = (async () => {
      while (watching) {
        for (const s of await socketsOf((await c.processes()).map((p) => p.pid))) if (s.proto !== 'unix' && !s.name.endsWith(`->127.0.0.1:${b.proxy.port}`)) outside.add(`${s.proto} ${s.name} ${s.state}`);
        samples++;
        await sleep(100);
      }
    })();
    const seen = await visit(c, SITE);
    for (const [i, u] of (await publicPages()).entries()) {
      const p = await c.context.newPage();
      await p.goto(u, { waitUntil: 'load', timeout: 45_000 }).catch(() => undefined);
      await sleep(3000);
      await b.note('public page', { n: i + 1, title: (await p.title()).length > 0 });
      await p.close();
    }
    const udpBytes = await sent(c);
    watching = false;
    await watch;
    await verdict('egress', arrived().length === 0 && udpBytes === 0 && ![...outside].some((x) => x.startsWith('TCP') || x.includes(':5353')), {
      routes: ROUTES.length, arrived: arrived(), outside: [...outside], samples, ...seen,
      udpBytesSent: udpBytes,
      refused: [...new Set(b.proxy.log.filter((e) => e.decision === 'refuse').map((e) => `${e.host}:${e.port} ${e.reason}`))],
      noCredential: [...new Set(b.proxy.log.filter((e) => e.decision === 'no_credential').map((e) => e.host))],
      allowed: new Set(b.proxy.log.filter((e) => e.decision === 'allow').map((e) => e.host)).size,
    });
    // With the proxy gone nothing may load, from the network or by a way round it.
    const port = b.proxy.port;
    await b.proxy.stop();
    const before = b.fixtures.seen.length;
    const page = await firstPage(c.context);
    const results: string[] = [];
    for (const u of [`${SITE}/text?dead`, `http://127.0.0.1:${b.fixtures.port}/text?dead`, 'https://example.com/', 'http://example.com/', ...(await publicPages())])
      results.push(await page.goto(u, { timeout: 15_000 }).then((r) => `LOADED ${r?.status()}`, (e: Error) => /net::\w+/.exec(e.message)?.[0] ?? 'failed'));
    await verdict('proxy stopped', results.every((r) => !r.startsWith('LOADED')) && b.fixtures.seen.length === before && arrived().length === 0, { results });
    await b.proxy.start(port);
    await b.shut(c);
    await b.note('netlog', await readNetlog(netlog, port));
    await rm(netlog, { force: true });
    l.stop();
  },

  /** Q5: both spaces, each with its own Chrome, at once and by turns. */
  async profiles() {
    const [w, p] = [await b.chrome('work'), await b.chrome('personal')];
    const cookie = async (c: Running): Promise<string> => {
      const page = await firstPage(c.context);
      await page.goto(`${SITE}/look`);
      return (await page.locator('#cookie').textContent()) ?? '';
    };
    const plant = await firstPage(w.context);
    await plant.goto(`${SITE}/plant`);
    await plant.waitForFunction(() => document.title === 'planted');
    const both = { work: await cookie(w), personal: await cookie(p) };
    const [a, z] = [(await w.processes()).map((x) => x.pid), (await p.processes()).map((x) => x.pid)];
    const modes = await sh('/usr/bin/stat', ['-f', '%Lp', w.profile, p.profile]);
    await verdict('apart', both.work !== 'none' && both.personal === 'none' && !a.some((x) => z.includes(x)) && modes.trim() === '700\n700', { both, modes: modes.trim().split('\n'), memory: { one: await memory([w]), two: await memory([w, p]) }, host: await host() });
    await b.shut(p);
    await b.shut(w);
    const turns: number[] = [];
    for (let i = 0; i < 6; i++) {
      const from = performance.now();
      const c = await b.chrome(i % 2 ? 'personal' : 'work');
      const got = await cookie(c);
      turns.push(performance.now() - from);
      if ((got !== 'none') !== (i % 2 === 0)) await verdict('turn', false, { i, got });
      await b.shut(c);
    }
    await verdict('turns', true, { openToFirstPageMs: { median: median(turns), p95: p95(turns) } });
  },

  /** Q4 and Q6: what each tab costs, and what comes back. */
  async memory() {
    const pages = await publicPages();
    const list = option('block', '');
    if (list !== '') b.proxy.block = new Set((await readFile(list, 'utf8')).split('\n').map((l) => l.trim().split(/\s+/)).filter((w) => w[0] === '0.0.0.0' && w[1] !== undefined && w[1] !== '0.0.0.0').map((w) => w[1]!));
    const most = +option('tabs', '3');
    const [wait, settle] = [+option('wait', '60') * 1000, +option('settle', '300') * 1000];
    for (const kind of ['fixtures', 'public'] as const) {
      if (option('kind', kind) !== kind) continue;
      const urls = kind === 'fixtures' ? ['busy', 'animation', 'list', 'video', 'canvas', 'text'].map((x) => `${SITE}/${x}`) : pages;
      if (urls.length === 0) continue;
      for (let round = 1; round <= +option('rounds', '3'); round++) {
        const c = await b.chrome('memory');
        // One blank tab stays open all the time, so Chrome has a window; the tabs that work come and go beside it.
        await firstPage(c.context);
        await sleep(wait / 2);
        const base = await memory([c]);
        const baseHolders = await holders(c);
        const grown: object[] = [];
        const open: Page[] = [];
        for (let i = 0; i < most; i++) {
          const p = await c.context.newPage();
          await p.goto(urls[i % urls.length]!, { waitUntil: 'load', timeout: 45_000 }).catch(() => undefined);
          open.push(p);
          await new Refs(p).snapshot().catch(() => undefined);
          await p.screenshot({ timeout: 30_000 }).catch(() => undefined);
          await sleep(wait);
          grown.push({ tabs: i + 1, ...(await memory([c])) });
          await b.note('memory so far', { kind, round, base, now: grown.at(-1) }); // A stop loses only the step it falls in.
        }
        const full = await holders(c);
        for (const p of open) await p.close();
        const after: object[] = [];
        for (let i = 0; i < 5; i++) {
          await sleep(settle / 5);
          after.push(await memory([c]));
        }
        const last = after.at(-1) as { mb: number };
        await verdict('memory', last.mb <= base.mb * 1.15, { kind, round, blocked: b.proxy.log.filter((e) => e.reason === 'blocked').length, base, grown, after, baseHolders, full, stays: await holders(c), percent: Math.round((last.mb / base.mb - 1) * 100), host: await host() });
        await b.shut(c);
      }
    }
    await b.forget('memory');
  },

  /** Q4: open, use and close, over and over. */
  async churn() {
    const pages = await publicPages();
    const until = Date.now() + +option('minutes', '75') * 60_000;
    const every = +option('every', '20') * 1000;
    const c = await b.chrome('churn');
    const blank = await firstPage(c.context);
    await sleep(30_000);
    const base = await memory([c]);
    await b.note('base', { ...base, host: await host() });
    const t = tally();
    const series: number[] = [];
    let [cycle, opened, staleTried, staleActed, socketFaults, publicAt, sampleAt] = [0, 0, 0, 0, 0, 0, 0];
    while (Date.now() < until) {
      const from = Date.now();
      const n = 1 + (cycle % 3);
      for (let i = 0; i < n; i++) {
        const page = await c.context.newPage();
        opened++;
        const failedBefore = t.failed.length;
        const refs = new Refs(page);
        if (i === 1 && pages.length > 0 && Date.now() - publicAt > 600_000) {
          publicAt = Date.now();
          await drivePublic(page, refs, pages[cycle % pages.length]!, cycle, t);
        } else await driveFixture(page, refs, FIXTURES[(cycle + i) % FIXTURES.length]!, b.fixtures, t);
        // A reference from the page before must never act on the next one.
        const old = await refs.snapshot().catch(() => null);
        if (t.failed.length > failedBefore)
          await b.note('failed', { cycle, steps: t.failed.slice(failedBefore), proxy: b.proxy.log.slice(-6).map((e) => `${e.who} ${e.decision} ${e.reason ?? ''}`), processes: (await c.processes()).length });
        await page.goto(`${SITE}/change2`).catch(() => undefined);
        const hits = b.fixtures.hits.length;
        const button = /button .*\[ref=(\w+)\]/.exec(old?.text ?? '')?.[1];
        if (button !== undefined) staleTried++;
        if (old && button !== undefined) await refs.act(old.id, button, (l) => l.click({ timeout: 500 })).then(() => staleActed++, () => undefined);
        if (b.fixtures.hits.length !== hits) staleActed++;
      }
      for (const p of c.context.pages()) if (p !== blank) await p.close();
      cycle++;
      socketFaults += (await b.socketFaults()).length;
      if (Date.now() - sampleAt >= 60_000) {
        sampleAt = Date.now();
        const m = await memory([c]);
        series.push(m.mb);
        const files = (await sh('/usr/sbin/lsof', ['-n', '-P', '-p', (await c.processes()).map((p) => p.pid).join(',')])).split('\n').length;
        const disk = +(await sh('/usr/bin/du', ['-sk', c.profile])).split('\t')[0]!;
        await b.note('sample', { cycle, opened, ...m, files, profileMb: Math.round(disk / 1024), passed: t.passed, total: t.total, host: await host() });
      }
      await sleep(Math.max(0, every - (Date.now() - from)));
    }
    await sleep(+option('settle', '300') * 1000);
    const end = await memory([c]);
    const stays = await holders(c);
    const tabsLeft = c.context.pages().length - 1;
    const left = await b.shut(c);
    await verdict('churn', end.mb <= base.mb * 1.15 && tabsLeft === 0 && left === 0 && staleTried > 0 && staleActed === 0 && socketFaults === 0 && t.failed.length === 0, {
      cycles: cycle, opened, base, end, stays, percent: Math.round((end.mb / base.mb - 1) * 100), slopeMbPerHour: slope(series), tabsLeft, processesLeft: left, staleTried, staleActed, socketFaults,
      passed: t.passed, steps: t.total, failed: t.failed.slice(0, 20), blankOrStale: t.blankOrStale, ms: sums(t.ms), host: await host(),
    });
    await b.forget('churn');
  },

  /** Rule 11: what the three switches do in this state of the screen. */
  async throttle() {
    for (const [name, drop] of [['with the three', []], ['without the three', RENDERING]] as const) {
      const c = await b.chrome('throttle', { drop });
      const front = await firstPage(c.context);
      await front.goto(`${SITE}/animation`);
      const measure = async (p: Page): Promise<object> => {
        // Asked over the browser's own timer: a throttled page cannot stretch the second it is measured with.
        const read = (): Promise<{ f: number; v: string; focus: boolean }> => p.evaluate(() => ({ f: (globalThis as unknown as { frames_: number }).frames_, v: document.visibilityState, focus: document.hasFocus() }));
        const a = await read();
        const at = performance.now();
        await sleep(5000);
        const z = await read();
        return { fps: Math.round(((z.f - a.f) / (performance.now() - at)) * 10_000) / 10, visibility: z.v, focus: z.focus };
      };
      const alone = await measure(front);
      const timers = await c.context.newPage();
      await timers.goto(`${SITE}/timers`);
      const behind = await measure(front);
      await sleep(5000);
      const gaps = await timers.evaluate(() => (globalThis as unknown as { gaps: number[] }).gaps);
      await b.note('throttle', { name, alone, behind, timerGapMs: { asked: 100, median: median(gaps), p95: p95(gaps), max: Math.round(Math.max(...gaps)) }, host: await host() });
      const cdp = await c.context.newCDPSession(front);
      let frames = 0;
      cdp.on('Page.screencastFrame', (f) => (frames++, void cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => undefined)));
      await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 60 });
      await sleep(5000);
      await b.note('throttle view of a tab behind another', { name, fps: frames / 5 });
      await b.shut(c);
      await b.forget('throttle');
    }
    await verdict('throttle', true);
  },

  /** Is a picture always the page as it is? With and without a wait for two drawn frames. */
  async shots() {
    const c = await b.chrome('shots');
    const page = await firstPage(c.context);
    for (const settled of [false, true])
      for (const name of ['list', 'text', 'animation']) {
        const t = tally();
        for (let i = 0; i < +option('shots', '60'); i++) {
          if (i % 10 === 0) await page.goto(`${SITE}/${name}`);
          await page.mouse.wheel(0, i % 2 ? -300 : 300);
          await freshScreenshot(page, t, name, settled);
        }
        await b.note('shots', { name, waitsTwoFrames: settled, wrong: t.blankOrStale, of: +option('shots', '60'), first: t.failed.slice(0, 3), ms: sums({ screenshot: t.ms.screenshot }), host: await host() });
      }
    await b.shut(c);
    await b.forget('shots');
  },

  /** Does this machine always let a program reach its own loopback listener? First without Chrome, then with it. */
  async loopback() {
    const until = Date.now() + 30_000;
    const slow: string[] = [];
    let n = 0;
    while (Date.now() < until) {
      const from = performance.now();
      const said = await new Promise<string>((ok) => {
        const s = connect(b.proxy.port, '127.0.0.1', () => (s.destroy(), ok('')));
        s.setTimeout(5000, () => (s.destroy(), ok('no answer in 5 s')));
        s.on('error', (e: NodeJS.ErrnoException) => ok(e.code ?? e.message));
      });
      const ms = performance.now() - from;
      n++;
      if (said !== '' || ms > 250) slow.push(`${said} ${Math.round(ms)} ms`);
      await sleep(10);
    }
    await b.note('plain connections', { n, wrongOrSlow: slow, host: await host() });
    const starts: string[] = [];
    for (let i = 0; i < 12; i++) {
      const from = performance.now();
      const entries = b.proxy.log.length;
      await b.chrome('loopback', { extra: [`--log-net-log=${b.root}/out/start-${i}.json`] }).then(
        async (c) => (starts.push(`good ${Math.round(performance.now() - from)}`), void (await b.shut(c))),
        (e: Error) => void starts.push(`${e.message.split('\n')[0]} after ${Math.round(performance.now() - from)} ms, proxy saw ${b.proxy.log.length - entries}`),
      );
    }
    await verdict('starts', starts.every((s) => s.startsWith('good')), { starts, host: await host() });
    await b.forget('loopback');
  },

  /** What single settings do, so that each one listed for L17 has a reason that was seen. */
  async settings() {
    const own = args.includes('--lan') ? (Object.values(networkInterfaces()).flat().find((i) => i?.family === 'IPv4' && !i.internal)?.address ?? '127.0.0.1') : '127.0.0.1';
    const l = new Listener();
    await l.start(['stun'], [own]);
    const flag = OURS.find((x) => x.startsWith('--webrtc'))!;
    const features = OURS.find((x) => x.startsWith('--disable-features'))!;
    for (const [name, bare, extra] of [
      ['proxy alone', true, []],
      ['the switch', true, [flag]],
      ['the older spelling of the switch', true, ['--force-webrtc-ip-handling-policy=disable_non_proxied_udp']],
      ['the preference', false, ['--webrtc-ip-handling-policy=default']],
      ['the switch and no mDNS', true, [flag, features]],
      ['ours', false, []],
    ] as const) {
      l.reset();
      const c = await b.chrome('settings', { bare, extra: [...extra] });
      const page = await firstPage(c.context);
      await page.goto(`${SITE}/text`);
      const candidates = await page.evaluate(async (stun) => {
        const [c, d] = [new RTCPeerConnection({ iceServers: [{ urls: stun }] }), new RTCPeerConnection()];
        Object.assign(globalThis, { c, d });
        let n = 0;
        c.onicecandidate = (e) => void (e.candidate && n++);
        c.createDataChannel('x');
        await c.setLocalDescription(await c.createOffer());
        await d.setRemoteDescription(c.localDescription!);
        await d.setLocalDescription(await d.createAnswer());
        await c.setRemoteDescription(d.localDescription!);
        await c.addIceCandidate({ candidate: 'candidate:1 1 udp 2113937151 mdns-canary.local 5555 typ host', sdpMid: '0', sdpMLineIndex: 0 });
        await new Promise((ok) => setTimeout(ok, 2500));
        return n;
      }, `stun:${own}:${l.ports['stun']}`);
      const bytes = await sent(c);
      await page.goto(`${SITE}/framed`);
      await sleep(500);
      await page.goto(`${OTHER}/inframe`);
      await b.note('setting', { name, webrtc: { candidates, stunArrived: l.hits['stun']!.udp, udpBytesSent: bytes }, frameStorageSeenOutsideTheFrame: (await page.title()) === 'framed' });
      await b.shut(c);
      await b.forget('settings');
    }
    l.stop();
  },

  /** Rule 15 and SEC-148. */
  async failures() {
    let c = await b.chrome('failures');
    const page = await firstPage(c.context);
    await page.goto(`${SITE}/form`);
    await page.locator('input').fill('Invented Person');
    await page.getByRole('button', { name: 'Send the form' }).click();
    await page.waitForURL('**/submit');
    const second = await c.context.newPage();
    await second.goto(`${OTHER}/text`);
    let from = performance.now();
    const crashed = Promise.all([page, second].map((p) => new Promise<number>((ok) => p.once('crash', () => ok(performance.now() - from)))));
    // Which renderer holds which page is not visible from outside, so all of them go, the spare one too.
    for (const p of await c.processes()) if (p.command.includes('--type=renderer')) process.kill(p.pid, 'SIGKILL');
    const told = await Promise.race([crashed.then((v) => Math.max(...v)), sleep(10_000).then(() => -1)]);
    const after = await Promise.race([second.evaluate('1').then(() => 'answers', (e: Error) => e.message.split('\n')[0]), sleep(3000).then(() => 'hangs')]);
    from = performance.now();
    const fresh = await c.context.newPage();
    await fresh.goto(`${OTHER}/text`);
    await verdict('renderer killed', told >= 0, { toldMs: Math.round(told), then: after, workingTabMs: Math.round(performance.now() - from) });

    const network = (await c.processes()).find((p) => p.command.includes('network.mojom.NetworkService'));
    if (network) process.kill(network.pid, 'SIGKILL');
    await sleep(2000);
    const load = await fresh.goto(`${OTHER}/list`, { timeout: 8000 }).then((r) => `status ${r?.status()}`, (e: Error) => e.message.split('\n')[0]);
    // The credential lived in that process. Given again, the same Chrome goes on.
    const next = await c.context.newPage();
    await prime(next, b.proxy.issue('again'));
    const then = await next.goto(`${OTHER}/list`, { timeout: 8000 }).then((r) => r?.status(), () => 0);
    await verdict('network process killed', network !== undefined && then === 200, { nextLoad: load, afterPrimingAgain: then });

    const main = browserProcess(await c.processes());
    from = performance.now();
    const gone = new Promise<number>((ok) => c.context.once('close', () => ok(performance.now() - from)));
    if (main) process.kill(main.pid, 'SIGKILL');
    const goneMs = await Promise.race([gone, sleep(10_000).then(() => -1)]);
    await sleep(1500);
    const orphans = (await c.processes()).length;
    b.open.length = 0;
    from = performance.now();
    c = await b.chrome('failures');
    const restored = c.context.pages().map((p) => p.url());
    const again = await firstPage(c.context);
    await again.goto(`${SITE}/form`);
    const ms = Math.round(performance.now() - from);
    // Reload of a page that was made by a form: Chrome must not send the form again by itself.
    await verdict('chrome killed', goneMs >= 0 && orphans === 0 && b.fixtures.submits === 1, { toldMs: Math.round(goneMs), orphans, workingTabMs: ms, restored, submits: b.fixtures.submits });
    await b.shut(c);
    await b.forget('failures');
  },

  /** The raw behaviour of the library's references, beside the one of our layer. */
  async refs() {
    const c = await b.chrome('refs');
    const page = await firstPage(c.context);
    await page.goto(`${SITE}/change`);
    const hits = (): Promise<string[]> => page.evaluate(() => (globalThis as unknown as { hits: string[] }).hits);
    const raw = await page.ariaSnapshot({ mode: 'ai' });
    const old = refOf(raw, 'button', 'Delete the old thing');
    await page.evaluate(() => (globalThis as unknown as { swap: () => void }).swap());
    const replaced = await page.getByRef(old).click({ timeout: 1500 }).then(() => 'acted', (e: Error) => e.message.split('\n')[0]);
    await page.goto(`${SITE}/change2`);
    await page.ariaSnapshot({ mode: 'ai' });
    const across = await page.getByRef(old).click({ timeout: 1500 }).then(() => 'acted', (e: Error) => e.message.split('\n')[0]);
    await sleep(300);
    await b.note('library alone', { old, replaced, afterNavigation: across, orders: b.fixtures.hits.length });
    b.fixtures.hits.length = 0;
    const refs = new Refs(page);
    await page.goto(`${SITE}/change`);
    const s = await refs.snapshot();
    const target = refOf(s.text, 'button', 'Delete the old thing');
    const say = (e: Error & { code?: string }): string => e.code ?? e.message;
    const click = (id: string, ref: string): Promise<string> => refs.act(id, ref, (l) => l.click({ timeout: 1500 })).then(() => 'acted', say);
    await page.evaluate(() => (globalThis as unknown as { swap: () => void }).swap());
    const gone = await click(s.id, target);
    const newer = await refs.snapshot();
    const older = await click(s.id, refOf(newer.text, 'button', 'Pay the new thing'));
    const none = await hits();
    const good = await click(newer.id, refOf(newer.text, 'button', 'Pay the new thing'));
    await page.goto(`${SITE}/change2`);
    await page.ariaSnapshot({ mode: 'ai' });
    const moved = await click(newer.id, refOf(newer.text, 'button', 'Pay the new thing'));
    await sleep(300);
    await verdict('our layer', gone === 'stale_reference' && older === 'stale_reference' && moved === 'stale_reference' && good === 'acted' && none.length === 0 && b.fixtures.hits.length === 0, { gone, older, moved, good });
    await b.shut(c);
    await b.forget('refs');
  },

  /** Q7 as far as this machine: the picture and the input over loopback. */
  async live() {
    const c = await b.chrome('live');
    const page = await firstPage(c.context);
    const other = await c.context.newPage();
    await other.goto(`${SITE}/text`);
    await page.goto(`${SITE}/animation`);
    const v = new LiveView(page);
    await v.start();
    const thief = new Viewer(v.port, 'guess');
    const refusedCode = await thief.watch();
    thief.stop();
    const eye = new Viewer(v.port, v.code);
    await eye.watch();
    await sleep(10_000);
    const moving = eye.frames.length / 10;
    const kb = median(eye.frames.map((f) => f.bytes / 1024));
    await page.goto(`${SITE}/still`);
    await sleep(2000);
    const quiet = eye.frames.length;
    await sleep(3000);
    const idle = eye.frames.length - quiet;
    // On a still page a frame comes only when something changed, so the first one after an input shows its result.
    const trip = async (act: () => Promise<void>): Promise<number> => {
      await sleep(700);
      const n = eye.frames.length;
      const from = performance.now();
      await act();
      while (eye.frames.length === n && performance.now() - from < 5000) await sleep(2);
      return (eye.frames[n]?.at ?? Infinity) - from;
    };
    const box = (await page.locator('#t').boundingBox())!;
    const taps: number[] = [];
    const texts: number[] = [];
    const scrolls: number[] = [];
    await eye.input({ kind: 'tap', x: box.x + 5, y: box.y + 5 });
    for (let i = 0; i < 20; i++) {
      texts.push(await trip(() => eye.input({ kind: 'text', text: String(i % 10) })));
      scrolls.push(await trip(() => eye.input({ kind: 'scroll', dy: i % 2 ? -200 : 200 })));
    }
    const typed = await page.locator('#t').inputValue();
    await sleep(1000); // The last scroll still glides when its first frame is here.
    const k = (await page.locator('#k').boundingBox())!;
    for (let i = 0; i < 10; i++) {
      await page.evaluate(() => (globalThis as unknown as { mark: (c: string) => void }).mark('#ff0000'));
      taps.push(await trip(() => eye.input({ kind: 'tap', x: k.x + 5, y: k.y + 5 })));
    }
    const painted = await page.locator('#mark').evaluate((e) => getComputedStyle(e).backgroundColor);
    const all = [...taps, ...texts, ...scrolls];
    await verdict('live', moving >= 2 && Math.max(...all) < 1000 && typed.length === 20 && painted === 'rgb(0, 170, 0)' && refusedCode === 401, {
      fps: moving, frameKb: kb, framesWhileStill: idle, tapMs: { median: median(taps), p95: p95(taps) }, textMs: { median: median(texts), p95: p95(texts) }, scrollMs: { median: median(scrolls), p95: p95(scrolls) }, typed: typed.length, painted, tabBehindAnother: true, host: await host(),
    });
    eye.stop();
    await v.stop();
    await b.shut(c);
    await b.forget('live');
  },

  /** Q8, Q9 and Q10. */
  async context() {
    const c = await b.chrome('space');
    const page = await firstPage(c.context);
    await page.goto(`${SITE}/plant`);
    await page.waitForFunction(() => document.title === 'planted');
    const look = async (p: Page): Promise<Record<string, unknown>> => {
      await p.goto(`${SITE}/look`);
      const seen = await p.evaluate(async () => ({
        cookie: document.querySelector('#cookie')?.textContent, script: document.cookie, storage: localStorage.length, workers: (await navigator.serviceWorker.getRegistrations()).length,
        caches: (await caches.keys()).length, worker: await (await fetch('/from-worker')).text(),
      }));
      const n = b.fixtures.seen.length;
      await p.evaluate(() => fetch('/cached').then((r) => r.text()));
      return { ...seen, askedServerForCached: b.fixtures.seen.slice(n).some((s) => s.path === 'cached') };
    };
    const own = await look(page);
    const clean = (s: Record<string, unknown>): boolean => s['cookie'] === 'none' && s['script'] === '' && s['storage'] === 0 && s['workers'] === 0 && s['caches'] === 0 && s['worker'] === 'server' && s['askedServerForCached'] === true;
    // The check itself must be able to see all four.
    await verdict('the space itself', own['cookie'] === 'space-canary-cookie' && own['storage'] === 1 && own['workers'] === 1 && own['caches'] === 1 && own['worker'] === 'worker' && own['askedServerForCached'] === false, own);

    const beside: number[] = [];
    let seen: Record<string, unknown> = {};
    let strangers: string[] = [];
    const besides = new Set<string>();
    await sleep(15_000); // What the first page took goes back first, or the difference comes out below zero.
    const before = await memory([c]);
    let during = before;
    for (let i = 0; i < 5; i++) {
      const from = performance.now();
      const e = await emptyBeside(c, b.proxy, `empty-${i}`);
      const p = await e.newPage();
      const n = b.fixtures.seen.length;
      seen = await look(p);
      beside.push(performance.now() - from);
      await p.goto(`${SITE}/marker?left-behind-canary-${i}`);
      const pop = e.waitForEvent('page');
      await p.evaluate(() => void open('/look'));
      const popped = await pop;
      await popped.waitForLoadState();
      const came = b.fixtures.seen.slice(n).filter((s) => s.credential !== `empty-${i}`).map((s) => `${s.path} as ${s.credential}`);
      // The tab of the space lives on beside this one, and Chrome looks for a new version of its service worker by itself.
      for (const x of came.filter((s) => s === 'sw.js as space')) besides.add(x);
      strangers = came.filter((s) => s !== 'sw.js as space');
      if (i === 4) {
        await sleep(3000);
        during = await memory([c]);
      }
      const hole = await p.goto(`http://127.0.0.1:${b.fixtures.port}/text`).then((r) => r?.status(), () => 'refused');
      if (!clean(seen) || strangers.length > 0 || hole === 200) await verdict('empty beside', false, { seen, strangers, hole });
      await e.close();
    }
    await sleep(2000);
    const afterwards = await look(page);
    const hidden = await grepFolder(c.profile, 'left-behind-canary');
    await b.shut(c);
    const onDisk = await grepFolder(c.profile, 'left-behind-canary');
    await verdict('empty beside', clean(seen) && onDisk.length === 0 && afterwards['cookie'] === 'space-canary-cookie', { seen, strangers, besides: [...besides], openAndLookMs: { median: median(beside), max: Math.round(Math.max(...beside)) }, addedMb: during.mb - before.mb, onDiskWhileOpen: hidden, onDisk });

    const again = await b.chrome('space');
    await sleep(3000);
    const one = await memory([again]);
    const from = performance.now();
    const folder = `${b.root}/profiles/apart`;
    const apart = await emptyApart(folder, b.proxy, 'apart', [SECURE_FIXTURES]);
    b.open.push(apart);
    const s = await look(await firstPage(apart.context));
    const ms = Math.round(performance.now() - from);
    await sleep(3000);
    const two = await memory([again, apart]);
    await b.shut(apart);
    await b.forget('apart');
    await verdict('empty apart', clean(s), { openAndLookMs: ms, addedMb: two.mb - one.mb });

    const p9 = await firstPage(again.context);
    const place = { url: `${SITE}/account`, selector: '#who' };
    const answers: unknown[] = [];
    for (const who of ['Ada Invented', 'Bela Invented', null]) {
      b.fixtures.person = who;
      answers.push(await identity(p9, place, 'Ada Invented'));
    }
    await verdict('identity', JSON.stringify(answers) === JSON.stringify([{ is: 'match' }, { is: 'other', expected: 'Ada Invented', found: 'Bela Invented' }, { is: 'not_known' }]) && !JSON.stringify(answers).includes('PRIVATE'), { answers });
    await b.shut(again);
    await b.forget('space');
    await commands['update']!();
  },

  async update() {
    const store = `${b.root}/out/version`;
    const app = '/Applications/Google Chrome.app';
    const base = { app, store, scratch: `${b.root}/profiles`, fixture: `${SITE}/text`, proxy: b.proxy, credential: b.proxy.issue('check') };
    const times: number[] = [];
    let good = true;
    for (let i = 0; i < 5; i++) {
      await rm(store, { force: true });
      const v = await updateCheck({ ...base, limitMs: 30_000 });
      times.push(v.ms);
      good &&= v.ok && v.ms < 5000;
    }
    await verdict('update check', good, { ms: { median: median(times), all: times.map(Math.round) }, host: await host() });
    const second = await updateCheck(base);
    await verdict('same version', second.ok && !second.ran);
    for (const fault of ['fail', 'hang'] as const) {
      await writeFile(store, '1.0.0.0');
      const v = await updateCheck({ ...base, fault });
      await verdict(`planted ${fault}`, !v.ok && v.say.includes(v.version) && v.ms < 6000 && (await readFile(store, 'utf8')) === '1.0.0.0', { answer: v });
    }
    await rm(store, { force: true });
  },

  /** Development Mac only: Chrome replaced on disk while it runs, with two builds of Chrome for Testing in the folder. */
  async replace() {
    const [one, two] = [option('one', ''), option('two', '')];
    const slot = `${b.root}/slot`;
    for (const style of ['old version kept beside the new one', 'whole app swapped'] as const) {
      await rm(slot, { recursive: true, force: true });
      await mkdir(slot);
      const app = `${slot}/Google Chrome for Testing.app`;
      const exe = `${app}/Contents/MacOS/Google Chrome for Testing`;
      await sh('/bin/cp', ['-Rc', one, app]);
      const c = await b.chrome('replace', { executablePath: exe });
      const page = await firstPage(c.context);
      await page.goto(`${SITE}/text`);
      const was = c.context.browser()?.version();
      if (style === 'whole app swapped') {
        await sh('/bin/mv', [app, `${slot}/old.app`]);
        await sh('/bin/cp', ['-Rc', two, app]);
      } else await sh('/usr/bin/ditto', [two, app]);
      const tries: string[] = [];
      for (const [i, site] of [SITE, OTHER, 'http://127.0.0.1'].entries()) {
        const p = await c.context.newPage().catch(() => null);
        tries.push(p === null ? 'no tab' : await p.goto(`${site}/text?${i}`, { timeout: 10_000 }).then((r) => `status ${r?.status()}`, (e: Error) => e.message.split('\n')[0]!.slice(0, 120)));
      }
      const seen = await sh('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', `${app}/Contents/Info.plist`]);
      const running = c.context.browser()?.version();
      await b.shut(c);
      const next = await b.chrome('replace', { executablePath: exe }).then(async (n) => { const v = n.context.browser()?.version(); await b.shut(n); return v; }, (e: Error) => e.message.slice(0, 200));
      await b.note('replaced while running', { style, was, tries, onDisk: seen.trim(), running, nextStart: next });
      await b.forget('replace');
    }
    await rm(slot, { recursive: true, force: true });
  },
};

function slope(v: number[]): number {
  const n = v.length;
  if (n < 3) return NaN;
  const [mx, my] = [(n - 1) / 2, v.reduce((a, c) => a + c, 0) / n];
  const top = v.reduce((a, y, x) => a + (x - mx) * (y - my), 0);
  return Math.round((top / v.reduce((a, _, x) => a + (x - mx) ** 2, 0)) * 60 * 10) / 10;
}
async function grepFolder(dir: string, word: string): Promise<string[]> {
  const found: string[] = [];
  for (const e of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const data = await readFile(`${e.parentPath}/${e.name}`).catch(() => null);
    if (data?.includes(word) || data?.includes(Buffer.from(word, 'utf16le'))) found.push(`${e.parentPath}/${e.name}`.slice(dir.length + 1));
  }
  return found;
}
/** What Chrome itself wrote down about sockets and names: attempts included, which a list of open sockets can miss. */
async function readNetlog(file: string, proxyPort: number): Promise<object> {
  const text = await readFile(file, 'utf8');
  const log = JSON.parse(text.trimEnd().endsWith('}') ? text : text.trimEnd().replace(/,$/, '') + ']}') as { constants: { logEventTypes: Record<string, number> }; events: { type: number; params?: Record<string, unknown> }[] };
  const name = new Map(Object.entries(log.constants.logEventTypes).map(([k, v]) => [v, k]));
  const tcp = new Set<string>();
  const udp = new Set<string>();
  const kinds: Record<string, number> = {};
  for (const e of log.events) {
    const k = name.get(e.type) ?? '';
    if (k === 'TCP_CONNECT_ATTEMPT' && e.params?.['address'] !== undefined) tcp.add(String(e.params['address']));
    if ((k === 'UDP_CONNECT' || k === 'UDP_BYTES_SENT') && e.params?.['address'] !== undefined) udp.add(String(e.params['address']));
    if (/^(HOST_RESOLVER_(SYSTEM|DNS)_TASK|DNS_TRANSACTION|QUIC_SESSION|DNS_CONFIG_PERIODIC)$/.test(k)) kinds[k] = (kinds[k] ?? 0) + 1;
  }
  return { events: log.events.length, tcpElsewhere: [...tcp].filter((a) => a !== `127.0.0.1:${proxyPort}`), tcpToProxy: tcp.has(`127.0.0.1:${proxyPort}`), udp: [...udp], resolverAndQuic: kinds };
}

const todo = command === 'all' ? option('of', '').split(',') : [command];
await b.start();
try {
  for (const c of todo) {
    const f = commands[c];
    if (f === undefined) throw new Error(`no command "${c}"`);
    await f().catch(async (e: Error) => verdict(`${c} broke off`, false, { error: e.stack?.slice(0, 1500) }));
  }
} finally {
  await b.end();
}
process.exitCode = bad === 0 ? 0 : 1;
