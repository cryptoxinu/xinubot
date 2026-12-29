import assert from 'node:assert/strict';
import type { DaemonModule } from '../../../daemon/src/host.ts';
import { planDoors, type PlanDoor } from '../../../daemon/src/models/plan-door.ts';
import { SHIPPED, modelsOfPlan } from '../../../daemon/src/models/vendor-list.ts';
import { claudePlanModule } from '../../../daemon/src/runtime/claude-plan/module.ts';
import type { SubscriptionTransport } from '../../../daemon/src/runtime/claude-plan/transport.ts';
import { signed } from '../../../daemon/test/support/engine-start.ts';
import { accountId } from '../../../daemon/test/support/sign-in.ts';
import type { WholeDaemon } from '../../../daemon/test/support/whole-daemon.ts';

/** One attended turn. Only the vendor login lives across two worlds. No provider key or native fallback. */
export function attended(o: {
  loginRoot: string;
  executable?: string;
  model: string;
  transport: SubscriptionTransport;
  confirm(door: PlanDoor, account: string, d: WholeDaemon): Promise<void>;
}) {
  const tools: string[] = [];
  const prompts: string[] = [];
  const account = accountId('');
  let sweep: (() => Promise<void>) | undefined;
  const transport: SubscriptionTransport = {
    open(options) {
      prompts.push(options.systemPrompt);
      tools.push(...(options.mcpServers['xinu']?.tools ?? []).map((t) => t.name));
      const session = o.transport.open(options);
      return {
        messages: () => session.messages(),
        initializationResult: () => session.initializationResult(),
        interrupt: () => session.interrupt(),
        close: () => session.close(),
        push(m) {
          prompts.push(JSON.stringify(m.message.content));
          session.push(m);
        },
      };
    },
  };
  return {
    tools,
    prompts,
    module(root: string): DaemonModule {
      const mod = claudePlanModule({
        dataDir: root,
        loginRoot: o.loginRoot,
        transport,
        subscriptionProvider: 'fake',
        ...(o.executable ? { executable: o.executable } : {}),
        baseEnv: { PATH: process.env['PATH'], HOME: root, TMPDIR: process.env['TMPDIR'] },
      });
      // wholeDaemon adds the fixture account just after startup. Run the orphan sweep once it exists.
      return {
        ...mod,
        work(h, t) {
          sweep = () => mod.work?.(h, t) ?? Promise.resolve();
          return Promise.resolve();
        },
      };
    },
    async ready(d: WholeDaemon) {
      assert.equal(await d.host.need('claude-plan'), 'ready');
      await (sweep ?? assert.fail('plan was not started'))();
      const model =
        modelsOfPlan(SHIPPED, 'claude').find((m) => m.id === o.model) ?? assert.fail('unknown plan model');
      const provider = { slug: 'fake', kind: 'plan_login', runtime: 'claude', models: [model] };
      d.store.tx((tx) =>
        tx
          .prepare('UPDATE accounts SET config = ? WHERE id = ?')
          .run([JSON.stringify({ provider }), account]),
      );
      const door = planDoors.get('claude') ?? assert.fail('no plan door');
      await o.confirm(door, account, d);
      assert.equal(door.signIn(account).step, 'signed_in');
      const at = d.host.clock.now();
      const value = {
        slug: 'fake',
        kind: 'model',
        dataClasses: ['public', 'personal'],
        trains: 'no',
        models: [{ model: model.id, role: 'primary' }],
        profiles: { [account]: true },
        billing: { plan: true, overage: false, account, at },
      };
      d.store.tx((tx) => signed(tx, { kind: 'provider_entry', key: 'personal/fake', value, at }));
    },
  };
}
