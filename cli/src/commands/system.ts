import { execFile } from 'node:child_process';
import type {
  AuditHead,
  DeviceRecord,
  DeviceStopAnswer,
  DeviceWork,
  DeviceWorkAnswer,
  HealthAnswer,
  JsonObject,
} from '@xinu/proto';
import type { Client } from '../client.ts';
import { failed } from '../failure.ts';
import { type Output, when } from '../io.ts';
import { findStop } from './stop-program.ts';

/** Runs the fixed command of Xinu Host (L08). It needs neither the daemon nor a pairing. */
export async function stop(out: Output, given?: string): Promise<void> {
  const program = given ?? (await findStop());
  return new Promise((resolve, reject) => {
    execFile(program, [], (e, stdout, stderr) => {
      if (e === null) {
        const said = stdout.trim() === '' ? 'Stopped. It starts again only at the Mac.' : stdout.trim();
        const warning = stderr.trim();
        if (warning === '') out.put({ stopped: true }, said);
        else out.put({ stopped: true, warning }, `${said}\n${warning}`);
        resolve();
      } else if (e.code === 'ENOENT') reject(failed('Xinu Host is not installed on this Mac'));
      else reject(failed(stderr.trim() === '' ? 'not everything was stopped' : stderr.trim()));
    });
  });
}

export async function pause(client: Client, out: Output, op?: string): Promise<void> {
  out.put(await client.change('/pause', {}, op), 'Paused. Only the app or the Mac can resume.');
}

export async function cancel(client: Client, out: Output, runId: string, op?: string): Promise<void> {
  out.put(await client.change(`/runs/${encodeURIComponent(runId)}/cancel`, {}, op), 'cancelled');
}

const deviceLine = (d: DeviceRecord): string =>
  [
    ...[d.id, d.kind, d.state, d.presence, d.canApprove ? 'can approve' : 'cannot approve', d.name],
    ...(d.lastSeenAt === undefined ? [] : [`last seen ${when(d.lastSeenAt)}`]),
  ].join('  ');

const listed = async (client: Client): Promise<DeviceRecord[]> =>
  (await client.get<{ devices: DeviceRecord[] }>('/devices')).devices;

export async function devices(client: Client, out: Output): Promise<void> {
  for (const d of await listed(client)) out.put(d, deviceLine(d));
}

export async function revoke(client: Client, out: Output, id: string, op?: string): Promise<void> {
  const done = await client.change<{ unanswered?: { id: string; name: string }[] }>(
    `/devices/${encodeURIComponent(id)}/revoke`,
    {},
    op,
  );
  const lines = (done.unanswered ?? []).map(
    (d) => `Nobody is left to say that ${d.id} “${d.name}” is yours. Pair it again at Xinu Host.`,
  );
  out.put(done, [`revoked ${id}`, ...lines].join('\n'));
  // Its own key is void from here on.
  if (id === client.pairing.deviceId) return;
  const { work } = await client.get<DeviceWorkAnswer>(`/devices/${encodeURIComponent(id)}/work`);
  if (work.length === 0) return;
  const talks = work.map((w) => `  ${w.bot}  ${nameOf(w)}`);
  const says =
    'What it began goes on, but asks you from now on, also under “run everything” and full access:';
  out.put({ work }, [says, ...talks, `To stop that as well: xinu devices stop ${id}`].join('\n'));
}

/** On one line, as the others of the list. */
const nameOf = ({ threadId, title = '' }: DeviceWork): string => {
  if (threadId === undefined) return 'a talk that only that device could read';
  return title.trim() === '' ? threadId : title.replace(/\s+/g, ' ');
};

export async function stopWork(client: Client, out: Output, id: string, op?: string): Promise<void> {
  const done = await client.change<DeviceStopAnswer>(`/devices/${encodeURIComponent(id)}/stop`, {}, op);
  out.put({ ...done }, `stopped: ${done.stopped}`);
}

export async function usage(client: Client, out: Output): Promise<void> {
  const report = await client.get('/usage');
  out.put(report, JSON.stringify(report, null, 2));
}

/** What helps to find a fault. It holds no content. */
export async function diagnose(client: Client, out: Output): Promise<void> {
  const began = performance.now();
  await client.connection.hello();
  const ms = Math.round(performance.now() - began);
  const health = await client.get<HealthAnswer>('/health');
  const all = await listed(client);
  const audit = await client.get<AuditHead & JsonObject>('/audit/head');
  const { host, epoch } = client.pairing;
  out.put(
    { link: { host, ms, epoch } },
    `link: ${host} answers in ${ms} ms and has the right key, epoch ${epoch}`,
  );
  for (const c of health.components) {
    out.put({ component: c }, `${c.component}: ${c.state}${c.detail === undefined ? '' : `, ${c.detail}`}`);
  }
  for (const d of health.dates) out.put({ date: d }, `date: ${JSON.stringify(d)}`);
  for (const d of all) out.put({ device: d }, `device: ${deviceLine(d)}`);
  out.put({ audit }, `audit log: ${audit.n} entries, head ${audit.n === 0 ? 'none' : audit.hash}`);
}
