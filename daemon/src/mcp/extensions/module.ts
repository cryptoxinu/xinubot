import { join } from 'node:path';
import type { JsonObject } from '@xinu/proto';
import type { Importer, Importers } from '../../bots/import/registry.ts';
import { WORK } from '../../desk/work-open.ts';
import { XinuError } from '../../errors.ts';
import { Files } from '../../gateway/files.ts';
import { mountExtensions } from '../../gateway/routes/extensions.ts';
import type { DaemonModule } from '../../host.ts';
import { registerSystemJob } from '../../engine/registry.ts';
import { onPolicyChange, onPolicyConfirm, registerFacts } from '../../policy/index.ts';
import type { ChangedItem } from '../../policy/registries.ts';
import type { Reader } from '../../engine/rows.ts';
import { scriptIn } from '../../skills/scripts.ts';
import { SKILL_KEY, settingIn } from '../../skills/settings.ts';
import { InstalledSkills } from '../../skills/sources/installed.ts';
import type { Store } from '../../store/index.ts';
import type { Folders } from '../../tools/paths/folders.ts';
import { PLUG_IN_TOOL, plugInLinks, plugInTool } from '../../tools/plug-in/index.ts';
import { registerLinks } from '../../web/address-record.ts';
import { Http } from '../../web/http.ts';
import { ServerIds } from '../begin.ts';
import type { PlugInServers } from '../from-plug-in.ts';
import { PinnedCopies } from '../pinned-copy.ts';
import { requireNoKey, requireNoKeyIn } from './git/address.ts';
import { GitFetcher } from './git/fetch.ts';
import { PlugIns } from './plug-ins.ts';
import { currentOf, reportOf, versionsOf } from './rows.ts';
import { filesOfSource, inputOf } from './source.ts';
import { CONTAINERS, notNow } from './types.ts';
import { outsideName } from '../../policy/outside-name.ts';

declare module '../../host.ts' {
  interface PortMap {
    extensions: {
      /** Looks whether a repository has something newer under the name that the owner gave, and asks them. */
      lookForNewer(): Promise<void>;
    };
  }
}

/** The key of a part that runs code, which nobody can sign by itself: `extension:<id>:<part>`. */
const PARTS = 'extension:';

const notByItself = (): never => {
  if (WORK.open)
    throw new XinuError(
      'unsupported',
      "Not by itself: a program of a plug-in runs in the bot's own Mac alone, once you turn its skill on or add its tools",
      { kind: 'not_allowed' },
    );
  throw new XinuError(
    'unsupported',
    'Not yet: programs that come with a plug-in run only once the bot has a Mac of its own',
    { kind: 'not_built', lane: CONTAINERS },
  );
};
/** The plug-in and the skill that a setting speaks of; null for a skill from elsewhere. */
function skillOf(r: Reader, key: string): { id: string; name: string } | null {
  const [, id = '', name = ''] = /^skill:([a-z0-9][a-z0-9-]*):([^/]+)/.exec(key) ?? [];
  return versionsOf(r, id).length === 0 ? null : { id, name };
}

/** Before the owner is asked to turn a skill of a plug-in on, and again before it holds. */
function checkSkill(r: Reader, { key, value }: ChangedItem): void {
  const at = skillOf(r, key);
  if (at === null || value === null) return;
  if (scriptIn(key) !== null) return notByItself();
  const set = settingIn(value);
  if (set === null) return; // the rule of the skills refuses it
  if (!WORK.open && Object.keys(set.scripts).length > 0) return notByItself();
  if (!set.enabled) return;
  const p = currentOf(r, at.id);
  if (p?.state !== 'installed')
    throw new XinuError('conflict', 'install the plug-in first', { field: 'key', id: at.id });
  if (p.skills[at.name] !== set.digest)
    throw new XinuError('conflict', 'this is not the skill that is installed', { field: 'digest' });
}
/** Whose skill it is, for the sheet: the key alone names an id that code has made. */
function wordsOf(r: Reader, { key }: ChangedItem): string[] {
  const at = skillOf(r, key);
  const p = at === null ? null : currentOf(r, at.id);
  const report = p === null ? null : reportOf(r, p.importId);
  if (at === null || report === null) return [];
  const item = report.items.find((i) => i.kind === 'skill' && i.name === at.name);
  return [
    `a skill of the plug-in "${outsideName(report.name)}", in the words of its author`,
    ...(item?.kind === 'skill' && item.description !== '' ? [`it says: ${item.description}`] : []),
  ];
}

/** The archive that an import reads, also one that holds a catalogue. */
function blobOf(body: JsonObject): string | null {
  const files = filesOfSource(inputOf(body).source);
  return files?.kind === 'archive' ? files.blob : null;
}

declare module '../../host.ts' {
  interface PortMap {
    /** The servers that came with the plug-ins that are installed (R-729). */
    plugInServers: PlugInServers;
  }
}

/** Plug-ins of somebody else (L28b): imported as data. Their programs run only in the bot's own Mac after approval. */
export function extensionsModule(o: {
  /** The data folder. */
  folder: string;
  /** For tests, whose repositories have certificates that nobody else knows. */
  ca?: string;
}): DaemonModule {
  let plugIns: PlugIns | null = null;
  let imports: Importers | null = null;
  let unhook: (() => void) | null = null;
  return {
    name: 'extensions',
    core: false,
    // Only what is always there. The others can be off, and Xinu Bot starts without them: what needs one says so.
    requires: ['policy', 'audit', 'quotas', 'redactor', 'blobs'],
    wants: ['mcpHub'],
    wire(h) {
      const store = (): Store => h.store;
      const folders = (): Folders => h.optional('folders') ?? notNow('folders');
      const copies = new PinnedCopies({
        folder: join(o.folder, 'extensions'),
        room: () => h.port('quotas').assertRoom('files'),
      });
      const clean = (text: string): string => h.port('redactor').redact(text, 'store', { thread: null }).text;
      const made = new PlugIns({
        ...{ store, clock: h.clock, log: () => h.log, copies },
        nameOf: (r, bot) => h.optional('roster')?.find(r, bot)?.file?.name ?? bot,
        ids: new ServerIds(store, (id) => copies.isOfOther(id, 'plugIn')),
        ...{ blobs: () => h.port('blobs'), folders },
        ...{ proposals: () => h.optional('proposals'), audit: () => h.port('audit') },
        clean,
        disconnect: (t, id) => h.optional('mcpHub')?.withoutPlugIn(t, id),
        scratch: join(o.folder, 'workspaces', '.plug-ins'),
        git: new GitFetcher(
          new Http({
            ...{ dialer: () => h.optional('guardedDialer') ?? notNow('guardedDialer'), clock: h.clock },
            ...(o.ca === undefined ? {} : { ca: o.ca }),
          }),
          h.clock,
        ),
      });
      plugIns = made;
      h.provide('plugInServers', made);
      const importer: Importer = {
        kind: 'extension',
        // It can wait for a server on the web.
        isLong: true,
        archiveOf: (body) => blobOf(body),
        check(r, body, deviceId) {
          const { source, space } = inputOf(body);
          if (source.kind === 'git') requireNoKey(source, clean);
          if (source.kind === 'link') {
            requireNoKeyIn('link', source.link, clean);
            requireNoKeyIn('version', source.version ?? '', clean);
          }
          const files = filesOfSource(source);
          if (files?.kind === 'archive') {
            const seen = new Files({ store: h.store, r, deviceId, now: h.clock.now() });
            // A purge of an earlier import can have taken the file before the record of its upload ends.
            if (
              seen.held(files.blob) === null ||
              r.prepare('SELECT 1 FROM blobs WHERE sha256 = ?').get([files.blob]) === undefined
            )
              throw new XinuError('not_found', 'no such file', { field: 'blob' });
          }
          if (
            files?.kind === 'folder' &&
            !folders()
              .list(space)
              .some((f) => f.id === files.place.folderId)
          )
            throw new XinuError('not_found', 'this folder is not open in this space', { field: 'folderId' });
          if (source.kind === 'previous' && versionsOf(r, source.id).length === 0)
            throw new XinuError('not_found', 'there is no such plug-in', { field: 'id' });
        },
        start: (body, job) => made.import(body, job),
      };
      h.extend('importers', (i) => {
        i.register(importer);
        imports = i;
      });
      h.extend('toolRegistry', (r) =>
        r.register(
          plugInTool({
            ...{ store, importers: () => imports ?? notNow('importers') },
            addresses: () => h.optional('addressRecord') ?? notNow('addressRecord'),
          }),
        ),
      );
      registerFacts(PLUG_IN_TOOL, '*', ['address']);
      registerLinks(PLUG_IN_TOOL, plugInLinks);
      h.extend('proposals', (p) =>
        p.addApplier({
          kind: 'extension',
          apply(t, proposal, accepted) {
            made.accept(t, proposal, accepted);
            return {};
          },
          refused: (t, proposal) => made.refuse(t, proposal),
        }),
      );
      const lookForNewer = (): Promise<void> =>
        made.lookForNewer((input) => imports?.begin('extension', input));
      h.provide('extensions', { lookForNewer });
      registerSystemJob('plug-ins.newer', 'daily@03:50', lookForNewer);
      h.extend('skills', (s) => s.addSource(new InstalledSkills(made)));
      // While the skills are off, the policy itself refuses such a key: nobody would carry it out.
      onPolicyChange('thing_setting', { check: checkSkill, words: wordsOf }, SKILL_KEY);
      // Nothing with such a key is ever in force: whoever asks for it hears why.
      onPolicyChange('thing_setting', { check: notByItself }, PARTS);
      onPolicyConfirm('thing_setting', PARTS, notByItself);
      mountExtensions({
        plugIns: made,
        proposals: () => h.optional('proposals'),
        home: () => h.optional('homeRepo'),
      });
    },
    async work(h) {
      unhook ??= h.store.onCommit((events) => {
        if (events.some((e) => e.type === 'purge.applied')) plugIns?.tidySoon();
        // The owner has signed a sheet, which may have opened a folder, or lets everything go on after a restore.
        if (events.some((e) => e.type === 'system.resumed' || e.type === 'proposal.resolved'))
          plugIns?.offerSoon();
      });
      // The wishes and the imports are theirs. Without them the plug-ins that are here still work and can be removed.
      if (h.optional('proposals') !== null) await h.need('bots');
      await plugIns?.begin();
      // What a stop has cut off goes on, and nobody waits for it.
      void imports?.again('extension');
    },
    async stop() {
      unhook?.();
      unhook = null;
      await imports?.close();
      await plugIns?.close();
    },
  };
}
