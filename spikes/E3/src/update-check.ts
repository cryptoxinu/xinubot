import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { launch, type LaunchOptions, type Running } from './launch.ts';
import { Refs, refOf } from './refs.ts';
import { processesOf, sh } from './sys.ts';

export const LIMIT_MS = 5000;
export async function installedVersion(app: string): Promise<string> {
  return (await sh('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', `${app}/Contents/Info.plist`])).trim();
}
export type Verdict = { ok: true; version: string; ms: number; ran: boolean } | { ok: false; version: string; ms: number; say: string };

/** Rule 23: runs once for each version that is not the one stored, on a throw-away profile. */
export async function updateCheck(
  o: { app: string; store: string; scratch: string; fixture: string; limitMs?: number; fault?: 'fail' | 'hang' } & Pick<LaunchOptions, 'proxy' | 'credential' | 'executablePath'>,
): Promise<Verdict> {
  const version = await installedVersion(o.app);
  if ((await readFile(o.store, 'utf8').catch(() => '')) === version) return { ok: true, version, ms: 0, ran: false };
  const from = performance.now();
  const profile = await mkdtemp(`${o.scratch}/check-`);
  let chrome: Running | undefined;
  let timer: NodeJS.Timeout | undefined;
  const steps = async (): Promise<void> => {
    chrome = await launch({
      profile,
      proxy: o.proxy,
      ...(o.credential && { credential: o.credential }),
      ...(o.executablePath !== undefined && { executablePath: o.executablePath }),
    });
    const page = chrome.context.pages()[0] ?? (await chrome.context.newPage());
    await page.goto(o.fixture);
    if (o.fault === 'hang') await new Promise(() => undefined);
    const refs = new Refs(page);
    const s = await refs.snapshot();
    await refs.act(s.id, refOf(s.text, 'button', o.fault === 'fail' ? 'Not there' : 'Press me'), (l) => l.click({ timeout: 2000 }));
    if (!(await refs.snapshot()).text.includes('Pressed')) throw new Error('the click did nothing');
    await chrome.context.close();
  };
  try {
    await Promise.race([steps(), new Promise((_, no) => (timer = setTimeout(() => no(new Error('too slow')), o.limitMs ?? LIMIT_MS)))]);
    const ms = performance.now() - from;
    await writeFile(o.store, version, { mode: 0o600 });
    return { ok: true, version, ms, ran: true };
  } catch {
    const ms = performance.now() - from;
    // Recorded processes of this profile only, and never by name.
    for (const p of await processesOf(profile)) killQuietly(p.pid);
    return { ok: false, version, ms, say: `Chrome updated to ${version}. The browser waits for an update of Xinu Host.` };
  } finally {
    clearTimeout(timer);
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}
function killQuietly(pid: number): void {
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // It ended by itself in between.
  }
}
