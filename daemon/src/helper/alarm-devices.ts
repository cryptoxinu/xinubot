import type { AlarmDevice } from '@xinu/proto';
import type { Host } from '../host.ts';
import type { HostClient } from './host-ports.ts';

const MOST = 20;

/**
 * Tells Xinu Host which phones it can wake by itself while this daemon is down (R-562): at each start, and when the list
 * changed. A device in question is not one of them. Xinu Host gets the address of the phone and nothing of what the daemon
 * would say.
 */
export function alarmDevices(h: Pick<Host, 'store'>, client: Pick<HostClient, 'call'>): () => Promise<void> {
  let told: string | null = null;
  return async () => {
    const rows = h.store.readTx((r) =>
      r
        .prepare(
          `SELECT p.token, p.environment, p.topic FROM push_tokens p JOIN devices d ON d.id = p.device_id
           WHERE p.kind = 'alert' AND d.state = 'enrolled' AND d.is_owners = 1
           ORDER BY p.created_at DESC, p.token LIMIT ?`,
        )
        .all([MOST]),
    );
    const devices: AlarmDevice[] = rows.map((d) => ({
      ...{ token: String(d['token']), environment: String(d['environment']), topic: String(d['topic']) },
    }));
    const now = JSON.stringify(devices);
    if (now === told) return;
    await client.call('system.alarm_devices', { devices });
    told = now;
  };
}
