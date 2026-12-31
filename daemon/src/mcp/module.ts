import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { listedOf, readDirectory } from '../connections/directory.ts';
import { registerConnectionSource, registerGuide } from '../connections/registry.ts';
import { registerSystemJob } from '../engine/module.ts';
import { XinuError } from '../errors.ts';
import type { Reader } from '../engine/rows.ts';
import type { DaemonModule } from '../host.ts';
import { registerSubjectRule } from '../policy/index.ts';
import { promptPart } from '../prompt/parts.ts';
import type { Store } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import { developerTools } from '../tools/shell/developer.ts';
import { registerLinks } from '../web/address-record.ts';
import { Http } from '../web/http.ts';
import { ServerIds } from './begin.ts';
import { McpCalls } from './calls.ts';
import { OWN_APP, OWN_APP_SECRET, descriptorOfRow } from './descriptors.ts';
import { McpHub } from './hub.ts';
import { indexText } from './index-text.ts';
import { linksIn } from './links.ts';
import { Lists } from './lists.ts';
import { LocalServers } from './local.ts';
import { PinnedCopies } from './pinned-copy.ts';
import { Reach } from './reach.ts';
import { registerSettings } from './settings.ts';
import { Sheets } from './sheets.ts';

declare module '../host.ts' {
  interface PortMap {
    mcpHub: McpHub;
  }
}

export interface McpOptions {
  /** The data folder. */
  folder: string;
  /** Only a test gives it: who signed the certificates of its internet. */
  ca?: string;
  /** Only a test gives it: what stands in the place of the services that this build knows. */
  directory?: unknown;
  /** Whether servers of plug-ins run in the bot's own Mac. With that switch off, no part has the port for it. */
  ownMac: boolean;
}

/** Servers of the Model Context Protocol: added by the owner, signed by the owner, and looked up only when needed. */
export function mcpModule(o: McpOptions): DaemonModule {
  let hub: McpHub | null = null;
  let unhook: (() => void) | null = null;
  return {
    name: 'mcp',
    core: false,
    requires: [
      'policy',
      'policyChanges',
      'toolRegistry',
      'actionStates',
      'audit',
      'quotas',
      'botList',
      'redactor',
    ],
    wants: [
      ...(['connections', 'workspace', 'guardedDialer', 'egressProxy', 'folders'] as const),
      'plugInServers' as const,
      ...(o.ownMac ? (['macServers'] as const) : []),
    ],
    wire(h) {
      const { clock } = h;
      const store = (): Store => h.store;
      const audit = () => h.port('audit');
      const clean = (text: string, thread: string | null): string =>
        h.port('redactor').redact(text, 'store', { thread }).text;
      // What a server says of itself and what its set-up holds is of no conversation.
      const cleanOfNone = (text: string): string => clean(text, null);
      const http = new Http({
        ...{ dialer: () => h.port('guardedDialer'), clock },
        ...(o.ca === undefined ? {} : { ca: o.ca }),
      });
      const copies = new PinnedCopies({
        folder: join(o.folder, 'extensions'),
        room: () => h.port('quotas').assertRoom('files'),
      });
      const there = () => h.optional('macServers');
      const locals = new LocalServers({
        ...{ clock, log: h.log, node: process.execPath, developer: developerTools() },
        sandbox: () => h.optional('sandbox'),
        ready: () => h.need('core-shell'),
        proxy: () => h.port('egressProxy'),
        there,
        onRefused: (server, host) => made.refused(server, host),
        jobs: join(o.folder, 'workspaces', '.connectors', 'jobs'),
        onChanged: (server) => made.changed(server),
        onStopped: (server, why) => made.stoppedByItself(server, why),
        audit: (server, what, details) => made.noted(server, what, details),
      });
      const reach = new Reach({
        ...{ http, locals, copies, folders: () => h.port('folders'), data: o.folder },
        onChanged: (server) => made.changed(server),
        onSpoiled: (s) => made.spoiled(s),
      });
      const lists = new Lists({
        ...{ store, clock, clean: cleanOfNone },
        onRestless: (t, s) => made.restless(t, s),
      });
      const changes = () => h.port('policyChanges');
      const bots = (r: Reader) => h.port('botList').list(r);
      const sheets = new Sheets({ clock, changes, bots });
      const connections = () => h.port('connections');
      const calls = new McpCalls({
        ...{ clock, store, audit, connections, reach, lists, clean, newId: () => randomUUID().slice(0, 8) },
        workspace: () => h.port('workspace'),
      });
      const made: McpHub = new McpHub({
        ...{ clock, store, audit, connections, http, copies, locals, reach, lists, sheets, calls, changes },
        ...{ log: () => h.log, grants: () => h.optional('grants'), folders: () => h.port('folders') },
        states: () => h.port('actionStates'),
        ...{ plugIns: () => h.optional('plugInServers'), isThere: () => there() !== null },
        ids: new ServerIds(store, (id) => copies.isOfOther(id, 'server')),
        isSecret: (value) => cleanOfNone(value) !== value,
      });
      hub = made;
      h.provide('mcpHub', made);
      registerConnectionSource('mcp', {
        list: () => made.offered(),
        get: (a) => descriptorOfRow(made, a),
        async begin(definition, q) {
          // Its sheets follow from what is committed, which it hears once it works.
          if ((await h.need('mcp')) === 'off')
            throw new XinuError('unsupported', 'connectors are switched off on this Mac');
          return made.begin(definition, q);
        },
      });
      const { entries, faults } = readDirectory(o.directory);
      for (const why of faults) h.log.info('directory.dropped', { why });
      const listed = entries.map(listedOf);
      made.directory(() => listed);
      for (const { guide } of entries) if (guide !== undefined) registerGuide(guide);
      registerSystemJob('connections.directory', 'weekly@sun@04:15', () => made.probeListed());
      registerGuide(OWN_APP);
      registerGuide(OWN_APP_SECRET);
      registerSettings({
        ...{ bots, after: (t, servers, deviceId) => made.signed(t, servers, deviceId) },
        refuses: (r, s) => made.refuses(r, s),
      });
      registerSubjectRule('mcp:*', '*', 'mcp', ({ account }) =>
        typeof account === 'string' ? [{ kind: 'account', account }] : [],
      );
      registerLinks('mcp:*', linksIn, { opens: true });
      h.extend('toolRegistry', (r) => r.addSource(made));
      promptPart(
        'indexes',
        // Every word of it is of the owner or of ours, so it makes no chat a foreign one.
        async (bot, space) => ({ connectors: indexText(await made.servers({ bot, space })), labels: NONE }),
        ['connectors'],
      );
    },
    async work(h) {
      unhook ??= h.store.onCommit((events) => hub?.saw(events));
      await hub?.start();
    },
    async stop() {
      unhook?.();
      unhook = null;
      await hub?.close();
    },
  };
}
