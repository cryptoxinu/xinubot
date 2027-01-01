import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installClaude, verifyInstalled } from '../../../daemon/src/runtime/claude-plan/install.ts';
import { allowed } from '../../../daemon/test/support/no-network.ts';

/** The pinned archives are authenticated by installClaude and rechecked before loading. */
export async function runtimeForSitting(dataDir: string) {
  const host = 'registry.npmjs.org';
  allowed.add(host);
  try {
    await installClaude({
      dataDir,
      async fetch(url) {
        if (new URL(url).origin !== 'https://' + host) throw Error('Unexpected registry');
        const reply = await globalThis.fetch(url, { redirect: 'error', signal: AbortSignal.timeout(120000) });
        if (!reply.ok) throw Error('Runtime unavailable');
        return new Uint8Array(await reply.arrayBuffer());
      },
    });
  } finally {
    allowed.delete(host);
  }
  const runtime = await verifyInstalled({ dataDir });
  if (!runtime.ready) throw Error(runtime.reason);
  return runtime;
}
type Logout = () => Promise<void>;
async function signOut(logout: Logout | undefined) {
  try {
    await logout?.();
  } catch {
    console.error('Vendor sign-out failed. Revoke this login from Claude settings.');
    throw Error('Sign-out failed');
  }
}
export async function sitting(
  run: (root: string, register: (logout: Logout) => void, signal: AbortSignal) => Promise<void>,
) {
  const root = mkdtempSync(join(tmpdir(), 'xinu-eval-plan-'));
  let logout: Logout | undefined;
  const cancelled = new AbortController();
  const stop = () => cancelled.abort();
  const signals = ['SIGTERM', 'SIGINT', 'SIGHUP'] as const;
  for (const name of signals) process.on(name, stop);
  try {
    await run(
      root,
      (fn) => {
        logout = fn;
      },
      cancelled.signal,
    );
  } finally {
    try {
      await signOut(logout);
    } finally {
      for (const name of signals) process.off(name, stop);
      rmSync(root, { recursive: true, force: true });
    }
  }
}
