import type {
  Operation,
  SignedTextWork,
  SignTextWork,
  TextWorkCard,
  TextWorkList,
  TextWorkOrder,
  TextWorkResult,
} from '@xinu/proto';
import { verifySignature } from '@xinu/proto/signing';
import { type Reader, epochOf, isHeldBy, isPaused } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Host } from '../../host.ts';
import { TEXT_WORK } from '../../policy/text-work.ts';
import type { CallContext } from '../../ports.ts';
import { type RouteInput, mount } from '../../routes.ts';
import type { Tx } from '../../store/index.ts';
import { isLockOn } from '../../unlock/settings.ts';
import type { TextConnector } from './connector.ts';
import { renew, wake } from './orders.ts';
import { routines } from './routine-orders.ts';

const gone = (): never => {
  throw new XinuError('not_found', 'no such text order on this device');
};
function allowed(r: Reader, c: CallContext, access: 'view' | 'revoke'): boolean {
  if (c.epoch !== epochOf(r) || (c.kind !== 'mac' && c.kind !== 'phone')) return false;
  const app = r
    .prepare("SELECT is_owners FROM devices WHERE id=? AND state='enrolled' AND disowned_at IS NULL")
    .get([c.deviceId]);
  // Withdrawing an order by id gives nothing back, even when confirmation is still pending.
  return app !== undefined && (access === 'revoke' || (TEXT_WORK.open && app['is_owners'] === 1));
}

export function listOrders(r: Reader, c: CallContext, now: number): TextWorkList {
  if (!allowed(r, c, 'view')) return { orders: [] };
  const orders = r
    .prepare(
      `SELECT state,body,renewal FROM text_orders WHERE device_id=? AND body IS NOT NULL
    AND state<>'ended' AND (expires_at>? OR state='ending') ORDER BY created_at`,
    )
    .all([c.deviceId, now])
    .map((row): TextWorkCard => ({
      renewal: row['renewal'] === 1,
      ordered: row['renewal'] === 0 && row['state'] === 'pending' && isLockOn(r) && !isPaused(r),
      order: JSON.parse(String(row['body'])) as TextWorkOrder,
      state: row['state'] as TextWorkCard['state'],
    }));
  return { orders };
}

function pending(r: Reader, c: CallContext, id: string, signed: SignedTextWork, now: number): TextWorkOrder {
  if (!allowed(r, c, 'view') || !isLockOn(r) || isPaused(r)) return gone();
  const row = r
    .prepare(
      `SELECT x.body,k.pub FROM text_orders x JOIN approval_keys k ON k.device_id=x.device_id
    JOIN accounts a ON a.id=x.account AND a.binding=x.body ->> '$.binding'
    WHERE x.id=? AND x.device_id=? AND x.state='pending' AND k.key_id=? AND k.state='active' AND x.expires_at>?`,
    )
    .get([id, c.deviceId, signed.keyId, now]);
  if (row === undefined) return gone();
  if (row['body'] !== signed.body || !verifySignature(signed.body, signed.signature, String(row['pub'])))
    throw new XinuError('bad_signature', 'the signature does not match the pending order');
  const order = JSON.parse(signed.body) as TextWorkOrder;
  if (order.epoch !== c.epoch || order.orderId !== id || order.deviceId !== c.deviceId) return gone();
  return order;
}

function finish(t: Tx, id: string): void {
  const row = t.prepare("SELECT message_id FROM text_orders WHERE id=? AND state='ending'").get([id]);
  if (row === undefined) return;
  t.prepare("UPDATE text_orders SET state='ended',body=NULL,signature=NULL WHERE id=?").run([id]);
  wake(t, String(row['message_id']));
}

/** An end is durable before contacting Host. A failure is retried even after restart. */
async function retire(h: Host, only?: { work: string; deviceId: string }): Promise<void> {
  const ids = h.store.readTx((r) =>
    r
      .prepare(
        "SELECT id FROM text_orders WHERE state='ending' AND (?1 IS NULL OR (work=?1 AND device_id=?2))",
      )
      .all([only?.work ?? null, only?.deviceId ?? null]),
  );
  for (const row of ids) {
    const orderId = String(row['id']);
    await h.port('helper').call('apple.messages.end_order', { orderId, all: false });
    h.store.tx((t) => {
      finish(t, orderId);
    });
  }
}

export function mountOrders(h: Host): void {
  mount<RouteInput, TextWorkList>('GET /text-orders', {
    handle(t, _, c) {
      return { status: 200, response: listOrders(t, c, h.clock.now()) };
    },
  });
  mount<RouteInput<SignTextWork>, TextWorkResult>('POST /text-orders/{id}/sign', {
    async prepare(q, c) {
      const id = q.params['id'] ?? '';
      const { signed } = q.body;
      // Host asks us before spending. A lost install reply can safely retry the identical body.
      h.store.tx((t) => {
        pending(t, c, id, signed, h.clock.now());
        if (
          t.prepare('UPDATE text_orders SET key_id=? WHERE id=? AND key_id IS NULL').run([signed.keyId, id])
            .changes !== 1
        )
          throw new XinuError('conflict', 'the signature is already being installed');
      });
      try {
        await h.port('helper').call('apple.messages.order', signed);
        return id;
      } catch (e) {
        cancelInstall(h, id);
        throw e;
      }
    },
    undo(id) {
      if (typeof id === 'string') cancelInstall(h, id);
    },
    handle(t, q, c, prepared) {
      const id = q.params['id'] ?? '';
      if (prepared !== id) return gone();
      const { signed } = q.body;
      const order = pending(t, c, id, signed, h.clock.now());
      t.prepare(
        "UPDATE text_orders SET state='ended',body=NULL,signature=NULL WHERE state='active' AND work=(SELECT work FROM text_orders WHERE id=?)",
      ).run([id]);
      t.prepare("UPDATE text_orders SET state='active',signature=? WHERE id=?").run([signed.signature, id]);
      wake(t, order.messageId);
      return { status: 200, response: { active: true } };
    },
  });
  mount<RouteInput<Operation>, TextWorkResult>('POST /text-orders/{id}/revoke', {
    async prepare(q, c) {
      const work = h.store.tx((t) => {
        if (!allowed(t, c, 'revoke')) return gone();
        const row = t
          .prepare('SELECT work FROM text_orders WHERE id=? AND device_id=?')
          .get([q.params['id'] ?? '', c.deviceId]);
        if (row === undefined) return gone();
        const key = String(row['work']);
        t.prepare(
          "UPDATE text_orders SET state='ending' WHERE work=? AND device_id=? AND state<>'ended'",
        ).run([key, c.deviceId]);
        return key;
      });
      await retire(h, { work, deviceId: c.deviceId });
      return work;
    },
    handle(t, _, c, work) {
      if (
        !allowed(t, c, 'revoke') ||
        typeof work !== 'string' ||
        t
          .prepare("SELECT 1 FROM text_orders WHERE work=? AND device_id=? AND state<>'ended'")
          .get([work, c.deviceId]) !== undefined
      )
        throw new XinuError('conflict', 'Host has not confirmed the end of this order');
      return { status: 200, response: { active: false } };
    },
  });
}
function cancelInstall(h: Host, id: string): void {
  h.store.tx((t) => {
    t.prepare("UPDATE text_orders SET key_id=NULL WHERE id=? AND state='pending'").run([id]);
  });
}

export function orderJobs(h: Host, texts: TextConnector) {
  let running = false;
  let again = false;
  const update = async (): Promise<void> => {
    if (!TEXT_WORK.open) return;
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      do {
        again = false;
        await retire(h);
        h.store.tx((t) => {
          const now = h.clock.now();
          renew(t, now);
        });
        await routines(h, texts);
      } while (again);
    } finally {
      running = false;
    }
  };
  const start = (): (() => void) => {
    if (!TEXT_WORK.open) return () => undefined;
    h.store.tx((t) => {
      t.prepare("UPDATE text_orders SET key_id=NULL WHERE state='pending' AND key_id IS NOT NULL").run();
    });
    const refresh = (): void => {
      void update().catch((e: unknown) => h.log.error('texts.orders', e));
    };
    refresh();
    return h.store.onCommit((events) => {
      if (events.some((e) => e.type === 'system.paused') && h.store.readTx((r) => isHeldBy(r, 'owner'))) {
        void h
          .port('helper')
          .call('apple.messages.end_order', { all: true })
          .catch((e: unknown) => h.log.error('texts.brake', e));
      }
      queueMicrotask(refresh);
    });
  };
  return { start, update };
}
