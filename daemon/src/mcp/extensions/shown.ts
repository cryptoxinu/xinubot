import type {
  ExtensionCommit,
  ExtensionItem,
  ExtensionOff,
  ExtensionRepository,
  ExtensionServerAdded,
  ExtensionShown,
  ExtensionUpdate,
  ExtensionVariable,
  JsonObject,
} from '@xinu/proto';
import type { Proposal, Proposals } from '../../bots/proposals.ts';
import { WORK } from '../../desk/work-open.ts';
import type { HomeRepo } from '../../bots/home-repo.ts';
import type { Reader } from '../../engine/rows.ts';
import { settingsOf } from '../../skills/settings.ts';
import { connectionsWith, routinesWith } from './leans.ts';
import { changeOf } from './plug-ins.ts';
import { whyNotThere } from '../guest-start.ts';
import { type Server, allServers } from '../rows.ts';
import { serverText } from './trust.ts';
import { type PlugIn, allPlugIns, isCurrent, reportOf } from './rows.ts';
import { CONTAINERS, type TrustItem, type TrustReport } from './types.ts';

/** So many files are listed that another version changes. The text that the owner signs has them all. */
const MOST_DIFFERENCES = 300;

/** Whether the owner has turned this skill on, at this digest. */
type IsOn = (key: string, digest: string) => boolean;

/** The connection of a server that came with a plug-in, by what the plug-in calls it. */
type AddedAs = (name: string) => ExtensionServerAdded | undefined;
function addedOf(all: readonly Server[], id: string, digest: string): AddedAs {
  return (name) => {
    const its = all.filter(
      ({ definition: d, account }) =>
        d.kind === 'local' && d.plugIn?.id === id && d.plugIn.server === name && account.state !== 'removing',
    );
    const [s] = its.toReversed();
    if (s?.definition.kind !== 'local') return undefined;
    const { networkHosts, plugIn } = s.definition;
    // Until the newest is signed, the one before it works on.
    return {
      ...{ accountId: s.id, space: s.space, older: plugIn?.digest !== digest, hosts: networkHosts },
      refused: s.refused ?? [],
    };
  };
}

/** `GET /extensions`: each plug-in once, as it is installed, or as it waits for the owner. */
export function shownPlugIns(
  r: Reader,
  proposals: Proposals | null,
  foundOf: (r: Reader, p: PlugIn) => ExtensionOff['found'],
  to: { deviceId: string; home: HomeRepo | null },
): ExtensionShown[] {
  const all = allPlugIns(r);
  const settings = settingsOf(r);
  const isOn: IsOn = (key, digest) => {
    const item = settings.get(key);
    return item?.trust === 'in_force' && item.value?.enabled === true && item.value.digest === digest;
  };
  const servers = WORK.open ? allServers(r) : [];
  const open = new Map((proposals?.open(r, 'extension') ?? []).map((p) => [changeOf(p).id, p] as const));
  return [...new Set(all.map((p) => p.id))].flatMap((id): ExtensionShown[] => {
    const mine = all.filter((p) => p.id === id);
    const one = mine.find(isCurrent) ?? mine.find((p) => p.state === 'offered');
    if (one === undefined || one.state === 'previous') return [];
    const asked = open.get(id);
    const previous = mine.find((p) => p.state === 'previous');
    const report = reportOf(r, one.importId);
    const found = one.state === 'files_changed' ? foundOf(r, one) : undefined;
    const isOnNow: IsOn = (key, digest) => one.state === 'installed' && isOn(key, digest);
    const isHere = one.state !== 'offered';
    const routines = isHere ? routinesWith(r, id, to) : [];
    const connections = isHere ? connectionsWith(r, report) : [];
    const update = asked === undefined ? null : updateOf(r, asked, { one, report, isOn: isOnNow });
    return [
      {
        ...{ id, digest: one.digest, state: one.state, importId: one.importId, since: one.createdAt },
        ...(report === null
          ? { name: id, items: [], unsupported: [], skipped: [] }
          : wordsOf(report, isOnNow, addedOf(servers, id, one.digest), found)),
        ...(previous === undefined ? {} : { previousDigest: previous.digest }),
        ...(asked === undefined ? {} : { proposalId: asked.id }),
        ...(update === null ? {} : { update }),
        ...(found === undefined ? {} : { off: { since: one.changedAt ?? one.createdAt, found } }),
        ...(routines.length === 0 ? {} : { routines }),
        ...(connections.length === 0 ? {} : { connections }),
      },
    ];
  });
}

// The app sends this source back for review. A restored catalogue may be gone and a tag may have moved.
function pinned({ url, commit, subdir }: ExtensionCommit): ExtensionRepository {
  return { kind: 'git', url, commit, ...(subdir === undefined ? {} : { subdir }) };
}

type Words = Omit<ExtensionShown, 'id' | 'digest' | 'state' | 'importId' | 'since'> & { files: number };
function wordsOf(report: TrustReport, isOn: IsOn, addedAs: AddedAs, found?: ExtensionOff['found']): Words {
  const { name, files, items, unsupported, skipped, git, variables } = report;
  const source = found === 'import_again' && git !== undefined ? pinned(git) : report.source;
  const { version, description, author, homepage, license } = report;
  return {
    ...{ name, files, items: items.map((i) => itemOf(i, isOn, addedAs)), unsupported, skipped },
    ...(version === undefined ? {} : { version }),
    ...(description === undefined ? {} : { description }),
    ...(author === undefined ? {} : { author }),
    ...(homepage === undefined ? {} : { homepage }),
    ...(license === undefined ? {} : { license }),
    // Whoever goes back signs the files of an earlier import, and it is that one which is told of here.
    ...(source.kind === 'previous' ? {} : { source }),
    ...(git === undefined ? {} : { git }),
    ...(variables === undefined ? {} : { variables: variablesOf(variables) }),
  };
}
function itemOf(i: TrustItem, isOn: IsOn, addedAs: AddedAs): ExtensionItem {
  if (i.kind === 'skill') return { ...i, enabled: isOn(i.key, i.digest) };
  // What the apps say in the place of a switch.
  if (i.kind === 'script' && WORK.open) return i;
  if (i.kind === 'local_server' && WORK.open) {
    const cannot = whyNotThere(i.commandLine[0] ?? '');
    const added = addedAs(i.name);
    return {
      ...{ ...i, text: serverText() },
      ...(cannot === null ? {} : { cannot }),
      ...(added === undefined ? {} : { added }),
    };
  }
  return i.kind === 'remote_server' ? i : { ...i, unsupported: { kind: 'not_built', lane: CONTAINERS } };
}
const variablesOf = (all: JsonObject): ExtensionVariable[] =>
  Object.entries(all).map(([name, text]) => ({ name, text: typeof text === 'string' ? text : '' }));

/** The other version that waits, or null when the question is about the one that is shown. */
function updateOf(
  r: Reader,
  asked: Proposal,
  now: { one: PlugIn; report: TrustReport | null; isOn: IsOn },
): ExtensionUpdate | null {
  const { digest, importId, toldBy } = changeOf(asked);
  const told = reportOf(r, toldBy);
  const next = reportOf(r, importId);
  if (digest === now.one.digest || next === null) return null;
  const was = new Map((now.report?.items ?? []).map((i) => [i.id, JSON.stringify(i)]));
  const ids = next.items.map((i) => i.id);
  return {
    way: told?.source.kind === 'previous' ? 'back' : 'update',
    ...{ proposalId: asked.id, importId, digest, ...wordsOf(next, now.isOn, () => undefined) },
    added: ids.filter((id) => !was.has(id)),
    changed: next.items.filter((i) => was.has(i.id) && was.get(i.id) !== JSON.stringify(i)).map((i) => i.id),
    gone: [...was.keys()].filter((id) => !ids.includes(id)),
    ...differencesOf(told, now.one),
  };
}
function differencesOf(
  told: TrustReport | null,
  { digest }: PlugIn,
): Pick<ExtensionUpdate, 'differences' | 'moreDifferences'> {
  const previous = told?.previous;
  if (previous?.changes === undefined || previous.digest !== digest) return {};
  const more = previous.changes.length - MOST_DIFFERENCES;
  return {
    differences: previous.changes.slice(0, MOST_DIFFERENCES),
    ...(more > 0 ? { moreDifferences: more } : {}),
  };
}
