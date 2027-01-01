import { join } from 'node:path';
import { accessModule } from './access/module.ts';
import { answeringModule } from './answering/module.ts';
import { attentionModule } from './attention/module.ts';
import { findersModule } from './finders/module.ts';
import { attentionRulesModule } from './attention/rules.ts';
import { backupModule } from './backup/module.ts';
import { delegationModule } from './bots/delegation/module.ts';
import { importerModule } from './bots/import/module.ts';
import { botsModule } from './bots/module.ts';
import { type BrowserOptions, browserModule } from './browser/module.ts';
import { BUILD_KIND } from './build-info.ts';
import { composeModule } from './compose/module.ts';
import { macModule } from './desk/module.ts';
import { deskWorkModule } from './desk/work-module.ts';
import { WORK } from './desk/work-open.ts';
import { documentsModule } from './documents/module.ts';
import { GRACE_MS } from './engine/lease.ts';
import { engineModule } from './engine/module.ts';
import { errandsModule } from './errands/module.ts';
import { exportModule } from './export/module.ts';
import { fileJobsModule } from './file-jobs/module.ts';
import { meetingsModule } from './meetings/module.ts';
import { waysIn } from './gateway/link.ts';
import { featuresModule } from './features/module.ts';
import { findModule } from './find/module.ts';
import { type Address, PORT } from './gateway/loopback.ts';
import { gatewayModule } from './gateway/module.ts';
import { type PushOptions, pushModule } from './gateway/push/module.ts';
import { type HelperLink, helperModule } from './helper/host-ports.ts';
import type { Phone } from './calls/line.ts';
import { CALLS_STOP_MS, callStopsModule, callsModule } from './calls/module.ts';
import { CALLS } from './calls/open.ts';
import { captureModule } from './capture/module.ts';
import { type CheckoutOptions, checkoutModule } from './checkout/module.ts';
import { GOOGLE_PICKED, cloudFilesModule } from './connections/files/module.ts';
import { connectionsModule } from './connections/module.ts';
import { codesModule } from './credentials/codes-module.ts';
import { credentialsModule } from './credentials/module.ts';
import type { ModuleEntry } from './host.ts';
import { ledgerModule } from './ledger/module.ts';
import { calendarModule } from './connectors/calendar/module.ts';
import { githubNoticesModule } from './connectors/github/module.ts';
import { mailModule } from './connectors/mail/module.ts';
import { appleMessagesModule } from './connectors/apple-messages/module.ts';
import { moreConnections } from './connectors/more/module.ts';
import { notesModule } from './connectors/notes/module.ts';
import { telegramModule } from './connectors/telegram/module.ts';
import { slackModule } from './connectors/slack/module.ts';
import { healthDaysModule } from './health-days/module.ts';
import { xModule } from './connectors/x/module.ts';
import { lookupsModule } from './lookups/module.ts';
import { extensionsModule } from './mcp/extensions/module.ts';
import { mcpModule } from './mcp/module.ts';
import { memoryModule } from './memory/module.ts';
import { purgeModule } from './memory/purge/module.ts';
import { modelControlModule } from './model-control/module.ts';
import { hostModule } from './host/module.ts';
import { installationModule } from './installation/module.ts';
import { upModule } from './host/up.ts';
import { houseModule } from './house/module.ts';
import { lentModule } from './lent/module.ts';
import { nodesModule } from './nodes/module.ts';
import { houseRulesModule } from './house/rules/module.ts';
import { HABITS_REFUSED } from './house/rules/refusal.ts';
import { moneyModule } from './money/module.ts';
import { sheetLinksModule } from './sheet-links/module.ts';
import { systemsModule } from './systems/module.ts';
import { trackersModule } from './trackers/module.ts';
import { transcriptsModule } from './transcripts/module.ts';
import { type ModelsOptions, modelsModule } from './models/module.ts';
import { outboundModule } from './outbound/module.ts';
import { type PicturesOptions, picturesModule } from './pictures/module.ts';
import { policyModule } from './policy/module.ts';
import { protectionModule } from './protection/module.ts';
import { PROTECTION } from './protection/open.ts';
import { retentionModule } from './retention/module.ts';
import type { Redactor } from './ports.ts';
import { restoreModule } from './restore/module.ts';
import { agentLoopModule } from './runtime/module.ts';
import { claudePlanModule } from './runtime/claude-plan/index.ts';
import { antigravityPlanModule } from './runtime/antigravity-plan/index.ts';
import { codexPlanModule } from './runtime/codex-plan/index.ts';
import { schedulerModule } from './scheduler/module.ts';
import { triesModule } from './tries/module.ts';
import { unlockModule } from './unlock/module.ts';
import { LOCK } from './unlock/open.ts';
import { silenceModule } from './scheduler/silence-module.ts';
import { triggersModule } from './scheduler/triggers/module.ts';
import { secondOpinionModule } from './second-opinion/module.ts';
import { shippedModule } from './shipped/module.ts';
import { skillsModule } from './skills/module.ts';
import { type DataDir, dataDir } from './store/datadir.ts';
import { storeModule } from './store/module.ts';
import { type LookupOptions, lookupModule } from './tasks/lookup/module.ts';
import { tasksModule } from './tasks/module.ts';
import { routinesModule } from './tasks/routine/module.ts';
import { taskRulesModule } from './tasks/rules/module.ts';
import { computersModule } from './computers/module.ts';
import { coreToolsModule } from './tools/core-tools.ts';
import { coreShellModule } from './tools/shell/module.ts';
import type { ToTrash } from './tools/files/trash.ts';
import { tryModule } from './try/module.ts';
import { noTryModule } from './try/none.ts';
import type { TryOutParts } from './try/out.ts';
import type { Known } from './update/ages.ts';
import { OPEN_WHILE_WAITING, type Waits } from './update/listener.ts';
import { updateModule } from './update/module.ts';
import type { ProvenanceCheck } from './update/provenance.ts';
import { waitsForWord } from './update/release.ts';
import { OPEN_IN_RESCUE, inRescue, rescueModule } from './update/rescue.ts';
import { vaultModule } from './vault/module.ts';
import { vaultUseModule } from './vault/use/module.ts';
import { localReader } from './vault/reader/local.ts';
import { viewsModule } from './views/module.ts';
import { voicesModule } from './voices/module.ts';
import { waysModule } from './ways/module.ts';
import { type WebOptions, webModule } from './web/module.ts';
import type { Health } from './works.ts';
import { wikiModule } from './wiki/module.ts';

/** Pictures are found by the search of the memory, and a purge finds what is kept of them, as with files. */
const FOUND: Pick<PicturesOptions, 'search' | 'places'> = {
  search: (h) => h.optional('indexer'),
  places: (h, place) => {
    h.extend('purger', (p) => {
      p.place(place);
    });
  },
};

/** Where other programs of this Mac call: beside the port of the daemon, so that two installations have two. */
const besides = (own: Address | null): number => (own?.port === 0 ? 0 : (own?.port ?? PORT) + 1);
/** Where the phone service comes in, by the owner's own way from outside: beside that one again. */
const callsBeside = (own: Address | null): number => (own?.port === 0 ? 0 : besides(own) + 1);

/**
 * Every part of the daemon, in the order they start; they stop in reverse. A lane adds one line. A part that is not
 * here does not exist (R-101).
 */
export const modules = (o: {
  dir: DataDir;
  redactor: Redactor;
  /** The port of this Mac, or null: then only the sockets lead here. */
  address: Address | null;
  link: () => HelperLink;
  shutdown: () => void;
  parts: () => Health[];
  /** Where a tool puts what the owner no longer wants. */
  toTrash: ToTrash;
  /** Only a test gives it: an internet of its own. */
  web?: Pick<WebOptions, 'net' | 'ca'>;
  /** Only a test gives it: a Chrome without a window. */
  browser?: Omit<BrowserOptions, 'folder'>;
  /** For tests: what is known of their sites. */
  lookup?: Pick<LookupOptions, 'sites'>;
  /** Only a test gives it: whether bots fill in forms on the web, in the place of the switch in `errands/open.ts`. */
  forms?: boolean;
  /** Only a test gives it: whether a further Mac may help, in the place of the switch in `nodes/open.ts`. */
  helpers?: boolean;
  /** Only a test gives it: whether a bot may work in one, in the place of the switch in `lent/open.ts`. */
  lent?: boolean;
  /** Only a test gives it: whether bots answer a conversation by themselves, in the place of `answering/open.ts`. */
  answers?: boolean;
  /** For tests: whether a bot may use what is in the vault. Else it is as `VAULT_USE` says. */
  vaultUse?: boolean;
  /** Only a test gives it: a shop that is played, in the place of the switch in `checkout/switch.ts`. */
  checkout?: CheckoutOptions;
  /** Only a test gives it: a phone line that is not real. No build has a way to a real one (R-643). */
  phone?: Phone;
  /** Only a test gives it: the real way to call, whatever the switch in `calls/open.ts` says, and where it comes in. */
  calls?: { port: number };
  /** Only a test gives it: whether GitHub may start work, in the place of the switch in `connectors/github/open.ts`. */
  github?: boolean;
  /** The synthetic import fixtures opt in while the lane is under review. */
  importer?: boolean;
  /** Only a test gives it: its stand-in for Apple's push service. */
  apple?: PushOptions;
  /** Only a test gives it: its server on this Mac stands for one of a vendor. */
  models?: Pick<ModelsOptions, 'vendorHere'>;
  /** Only a test gives it: the services that the build knows, and where our own document is published. */
  connections?: { directory?: unknown; document?: string; googlePicked?: true };
  /** Only a test gives it: who proves its made-up releases. */
  proves?: ProvenanceCheck;
  /** Only a test gives it: what is known of the things outside that end one day. */
  ages?: () => Known;
  /** Only a test gives it: the bytes that are free on the disk. */
  freeForUpdate?: () => Promise<number>;
  /** Only a test gives it: the same for a copy of the person's that comes back (R-725). */
  freeForCopy?: () => Promise<number>;
  /** Only a test gives it: the program of a try-out, and what is free for one. */
  tries?: Pick<TryOutParts, 'open' | 'program' | 'laid' | 'free' | 'reserve'>;
  /** Only a test gives it: where other programs of this Mac call. */
  hookPort?: number;
  /** Only a test gives it: how long the bots work on a new build before it is good. */
  trialMs?: number;
  /** A newer build has changed the database and did not come up: this one waits for the owner's word (L86). */
  waits?: Waits;
}): ModuleEntry[] => {
  const entries: ModuleEntry[] = [
    { module: storeModule(o) },
    // The record of being up (L85b). One that waits for the owner's word does no work, so that time counts as away.
    ...(o.waits === undefined ? [{ module: upModule({ dir: o.dir }), whenPaused: true as const }] : []),
    { module: restoreModule({ dir: o.dir, isCopy: o.waits !== undefined }), whenPaused: true },
    { module: helperModule({ ...o, run: join(o.dir.root, 'run') }), whenPaused: true },
    // Whose computer this is, before any part begins that would do too much on one of another person (L70).
    {
      module: installationModule({
        ...o,
        ...(o.freeForCopy === undefined ? {} : { free: o.freeForCopy }),
      }),
      whenPaused: true,
    },
    // The Mac itself (L85b): right behind its helper, so that the first news after a restart is how long it was away.
    ...(o.waits === undefined ? [{ module: hostModule(o), whenPaused: true as const }] : []),
    { module: modelsModule(o.models) },
    // Model control (L40): the owner's scoped model choices and the Fixed/Balanced switching orders, above L04. Nothing is
    // chosen while a daemon waits, and no sign-in of a plan is used then.
    ...(o.waits === undefined ? [{ module: modelControlModule() }] : []),
    { module: agentLoopModule() },
    // Claude on the owner's subscription (L39). A second runtime beside the native loop, chosen by the bot's model.
    // The login and per-thread work folders live under the data folder, by absolute path (R-147, audit N1).
    ...(o.waits === undefined ? [{ module: claudePlanModule({ dataDir: o.dir.root }) }] : []),
    // OpenAI's models on the owner's ChatGPT plan (L32), in the same lane.
    ...(o.waits === undefined ? [{ module: codexPlanModule({ folder: o.dir.root }) }] : []),
    // Google's models on the owner's Google plan (R-714), in the same lane. Its switch is off, and then it brings nothing.
    ...(o.waits === undefined ? [{ module: antigravityPlanModule({ folder: o.dir.root }) }] : []),
    { module: botsModule({ dir: o.dir, version: () => o.link().health.appVersion }), whenPaused: true },
    // What the owner has said of how a work is done, which holds without the part that learns it.
    { module: taskRulesModule() },
    { module: coreToolsModule({ folder: o.dir.root, toTrash: o.toTrash }) },
    { module: coreShellModule({ folder: o.dir.root }) },
    // The further Macs of the owner (L30), before the house, which one of them can be in.
    ...(o.waits === undefined
      ? [
          {
            module: nodesModule({
              ...(o.helpers === undefined ? {} : { isOpen: o.helpers }),
              ...(o.lent === undefined ? {} : { isLent: o.lent }),
            }),
            whenPaused: true as const,
          },
        ]
      : []),
    // A switch on the wall and its tile stay in step while the bots are paused.
    ...(o.waits === undefined ? [{ module: houseModule({ dir: o.dir }), whenPaused: true as const }] : []),
    { module: skillsModule({ folder: o.dir.root }) },
    // Workbooks and documents (L45). A daemon that waits reads none: it has no purge, which has to find what was read.
    ...(o.waits === undefined ? [{ module: documentsModule({ folder: o.dir.root }) }] : []),
    // Whole PDFs, with a second reader that checks each result (L50a). It works with the readers and writers above.
    ...(o.waits === undefined ? [{ module: fileJobsModule({ folder: o.dir.root }) }] : []),
    // What the owner's Mac writes down of a meeting, and the notes of it (W8).
    ...(o.waits === undefined ? [{ module: meetingsModule() }] : []),
    // Letters, reports and contracts in versions, each value with its source (L51a), on the makers above.
    ...(o.waits === undefined ? [{ module: composeModule({ folder: o.dir.root }) }] : []),
    // Pictures (L48): what is in one is read, and a model gets a copy of it. Not in a daemon that waits, for the same reason.
    ...(o.waits === undefined ? [{ module: picturesModule({ folder: o.dir.root, ...FOUND }) }] : []),
    // The rows of the owner's trackers, and the lists that fill them (L24).
    ...(o.waits === undefined ? [{ module: trackersModule() }] : []),
    // What the owner holds and what moved in their accounts, in three of those trackers (L43a).
    ...(o.waits === undefined ? [{ module: moneyModule() }] : []),
    // What the owner tells of becomes a row of the tracker that it fits (L91c).
    ...(o.waits === undefined ? [{ module: captureModule() }] : []),
    // Trackers that stay in step with a sheet that the owner keeps (L94).
    ...(o.waits === undefined ? [{ module: sheetLinksModule() }] : []),
    // Systems that a bot builds, on paper alone: code with tests, whose steps the clock starts (L41a).
    ...(o.waits === undefined ? [{ module: systemsModule({ dir: o.dir }) }] : []),
    // What the owner teaches a bot by talking (L89a), above skills and memory. The copy of a daemon that waits has no memory.
    // The places of such a task are looked up and compared (L89d). Its end of a run comes before that of the task.
    ...(o.waits === undefined
      ? [
          { module: lookupModule({ ...o.lookup, ...(o.web?.ca === undefined ? {} : { ca: o.web.ca }) }) },
          { module: tasksModule() },
        ]
      : []),
    // The same tasks at a time or on a watch (L89c).
    ...(o.waits === undefined ? [{ module: routinesModule() }] : []),
    { module: webModule({ folder: o.dir.root, ...o.web }) },
    // What is said in films, podcasts and recordings (W37). Beside the pages it needs the files, and the recogniser of this Mac.
    ...(o.waits === undefined ? [{ module: transcriptsModule({ folder: o.dir.root }) }] : []),
    // A real Chrome for what plain requests cannot do (L17). It starts at the first use and rests after two minutes. A daemon
    // that waits works on a copy, and leaves the sites where the owner is signed in alone.
    // Beside it, the hands that type a login of the owner's into the page it belongs to (L18a).
    ...(o.waits === undefined
      ? [
          { module: browserModule({ folder: o.dir.root, ...o.browser }) },
          // While paused it begins nothing, and closes what the last process had under way.
          { module: credentialsModule(), whenPaused: true as const },
          // The code that a site sends for a sign-in, from where the owner has signed that it may be read (L18b).
          { module: codesModule(), whenPaused: true as const },
          // What the owner keeps in the vault, used for them without the bot ever having it (L82a).
          {
            module: vaultUseModule({
              ...(o.vaultUse === undefined ? {} : { isOpen: o.vaultUse }),
              ...(o.web?.ca === undefined ? {} : { ca: o.web.ca }),
            }),
            whenPaused: true as const,
          },
          // Paying at a shop with a card of the owner's (L83).
          { module: checkoutModule(o.checkout), whenPaused: true as const },
        ]
      : []),
    // Forms on the web that a bot fills in and sends by one signed sheet (L46a).
    ...(o.waits === undefined
      ? [{ module: errandsModule(o.forms === undefined ? {} : { isOpen: o.forms }) }]
      : []),
    // Calls to businesses, each by a signed sheet of its own (L97). While paused it dials nothing, and it still ends a call
    // and closes what the last process had under way: at once, as somebody may still be on the telephone.
    ...(o.waits === undefined
      ? [
          {
            module: callsModule({
              ...(o.phone === undefined ? {} : { phone: o.phone }),
              port: callsBeside(o.address),
              ...(o.calls === undefined ? {} : { isOpen: true, port: o.calls.port }),
              ...(o.web?.ca === undefined ? {} : { ca: o.web.ca }),
            }),
            ...{ whenPaused: true as const, atOnce: true as const },
            // Whoever is on the telephone hears a goodbye. Without a way to call nobody is, and this much of a stop would be
            // taken from the requests and the parts that do have something to end.
            ...(CALLS.open || o.phone !== undefined || o.calls !== undefined
              ? { stopMs: CALLS_STOP_MS }
              : {}),
          },
        ]
      : []),
    { module: callStopsModule(), whenPaused: true },
    // Drafts in the owner's voice (L13a). They need memory and the purge, and a daemon that waits has neither.
    ...(o.waits === undefined ? [{ module: voicesModule() }] : []),
    // What the owner sends of them (L13b). Each connector below brings its own way out.
    ...(o.waits === undefined ? [{ module: outboundModule() }] : []),
    // The bots' computers: who has one, and its picture for the owner (L54). They are looked at and given back in a pause too.
    ...(o.waits === undefined ? [{ module: computersModule(), whenPaused: true as const }] : []),
    // A further Mac of the owner's that is lent to a bot for one work (R-730). What was lent ends also while paused.
    ...(o.waits === undefined
      ? [{ module: lentModule(o.lent === undefined ? {} : { isOpen: o.lent }), whenPaused: true as const }]
      : []),
    // The accounts of the owner. A pause and a removal of one count while Xinu Bot is paused as well. A daemon that waits
    // leaves them alone: by its older rows it would clear away the sign-ins that the newer build has renewed.
    ...(o.waits === undefined
      ? [
          {
            module: connectionsModule({
              isTest: BUILD_KIND !== 'release',
              ...(o.web?.ca === undefined ? {} : { ca: o.web.ca }),
              ...(o.connections?.document === undefined ? {} : { document: o.connections.document }),
            }),
            whenPaused: true as const,
          },
          // The files of an account at Google and at Microsoft (L36c). Mail is another part of the same suites.
          {
            module: cloudFilesModule({
              ...{ folder: o.dir.root },
              ...((o.connections?.googlePicked ?? GOOGLE_PICKED.open) && { picks: true }),
              ...(o.web?.ca === undefined ? {} : { ca: o.web.ca }),
            }),
          },
          // Servers of the Model Context Protocol. Each is an account, and its tools are found when they are needed.
          {
            module: mcpModule({
              ...{ folder: o.dir.root, directory: o.connections?.directory, ownMac: WORK.open },
              ...(o.web?.ca === undefined ? {} : { ca: o.web.ca }),
            }),
          },
          // Plug-ins of somebody else (L28b): their instructions alone are used, and nothing in them is run.
          {
            module: extensionsModule({
              ...{ folder: o.dir.root },
              ...(o.web?.ca === undefined ? {} : { ca: o.web.ca }),
            }),
            whenPaused: true as const,
          },
          // Who claims to be the owner or somebody they know, and what kind a file from outside really is.
          ...(PROTECTION.open ? [{ module: protectionModule(), whenPaused: true as const }] : []),
          // The owner's mail at Google, Microsoft 365 and iCloud or another server of IMAP (L20a). It reads and has no way to
          // send.
          { module: mailModule(o.web?.ca === undefined ? {} : { ca: o.web.ca }) },
          { module: moreConnections(o.dir.temp, o.web?.ca) },
          // The owner's private Telegram chats through a bot of their own (L37a). Nothing is asked without one.
          { module: telegramModule(o.web?.ca === undefined ? {} : { ca: o.web.ca }) },
          // The owner's texts in Messages on this Mac (L23). Xinu Host reads and sends them, each after a signature.
          { module: appleMessagesModule(LOCK.open ? 'ownerSessions' : null) },
          // Apple's Notes (L91b). The Mac app lists accounts for setup and reads notes only after the owner signs.
          { module: notesModule() },
          // The owner's calendars at the same services (L21).
          { module: calendarModule(o.web?.ca === undefined ? {} : { ca: o.web.ca }) },
          // Failed checks and requested reviews at GitHub, which start work of the owner's. Its switch is off.
          {
            module: githubNoticesModule({
              ...(o.github === undefined ? {} : { isOpen: o.github }),
              ...(o.web?.ca === undefined ? {} : { ca: o.web.ca }),
            }),
          },
          // The owner's Slack workspaces (L22). Nothing of it is asked before the owner has signed in there.
          { module: slackModule(o.web?.ca === undefined ? {} : { ca: o.web.ca }) },
          // The owner's own account at X (L44). It is off until the owner signs in there.
          { module: xModule(o.web?.ca === undefined ? {} : { ca: o.web.ca }) },
          // The weather, places and their opening hours (W36): public services, each with its switch under Connections.
          { module: lookupsModule() },
        ]
      : []),
    // Both work while paused too: decisions are taken, what expires, expires, and the system jobs run.
    { module: policyModule({ dir: o.dir }), whenPaused: true },
    // "Who tried" is there while paused, too, and without the lock.
    { module: triesModule(), whenPaused: true },
    // The owner opens their app, and what they order in it is theirs, also while paused.
    { module: unlockModule({ dir: o.dir }), whenPaused: true },
    // The owner's own four numbers a day (L25e). Off and the days themselves need no run, so they count while paused too.
    ...(o.waits === undefined ? [{ module: healthDaysModule(), whenPaused: true as const }] : []),
    // What the owner's choice "Full access" turns on (L53).
    { module: accessModule(), whenPaused: true },
    { module: silenceModule() },
    // When the owner may be told of something, whichever part is missing (R-665).
    { module: attentionRulesModule() },
    // A send that is under way has two seconds, and then its receipt is written.
    { module: engineModule({ folder: o.dir.root }), whenPaused: true, stopMs: GRACE_MS + 1000 },
    // The ledger is that of the data folder itself, also while the rest works on a copy of it.
    {
      module: ledgerModule(o.waits === undefined ? o : { dir: dataDir(o.waits.root), isCopy: true }),
      whenPaused: true,
    },
    // Of the copy of a daemon that waits nothing is purged, as its line in the ledger would end the way back, and a backup
    // of it would take the place of the newest one.
    ...(o.waits === undefined
      ? [
          // Behind the ledger, which knows at a start what a purge that was cut off has written there.
          { module: purgeModule({ dir: o.dir }), whenPaused: true as const },
          { module: memoryModule({ dir: o.dir }) },
          // Pages on people, companies and projects, written at night from what the modules above read (L38).
          { module: wikiModule() },
          // Finds a file of the owner over the places that the modules above bring (L47a), and in what memory knows of it.
          { module: findModule() },
          // An earlier assistant comes over (L15): what it brings waits for the owner, thing by thing.
          ...(o.importer === true
            ? [{ module: importerModule({ dir: o.dir, version: () => o.link().health.appVersion }) }]
            : []),
          // Bots ask each other, hand work on and split it (L14), above the bots and what they know.
          { module: delegationModule({ dir: o.dir }) },
          {
            module: backupModule({ dir: o.dir, version: () => o.link().health.appVersion }),
            whenPaused: true as const,
          },
          // What the owner takes along of a space (L34, part 5). It takes turns with the backups.
          { module: exportModule({ dir: o.dir }), whenPaused: true as const },
          // A Mac of the bot's own (L60a), behind the purge that names it. A Pause has to reach it, and a daemon that waits
          // starts nothing.
          { module: macModule({ folder: o.dir.root }), whenPaused: true as const },
          // What bots do in it (L60c). A Pause has to reach that as well.
          { module: deskWorkModule({ folder: o.dir.root }), whenPaused: true as const },
          // Nothing begins by itself while a daemon waits.
          { module: schedulerModule({ dir: o.dir, offersRefused: HABITS_REFUSED }) },
          { module: triggersModule({ dir: o.dir, hookPort: o.hookPort ?? besides(o.address) }) },
          // A conversation that a bot goes on answering for the owner, on their standing word (L42d).
          { module: answeringModule(o.answers === undefined ? {} : { isOpen: o.answers }) },
          // What the owner says that his home does by itself (L92b).
          { module: houseRulesModule() },
          // What the owner says about reminders (L91a), above the scheduler that keeps them.
          { module: attentionModule() },
          // What the bots notice by themselves (L91b), told by the way above.
          { module: findersModule() },
          // How the owner decides, read from what they do (L98), above memory and the parts that hold those acts.
          { module: waysModule() },
        ]
      : []),
    // Nothing is read in the copy of a daemon that waits, as nobody says anything there.
    {
      module: vaultModule({
        isCopy: o.waits !== undefined,
        ...(o.waits === undefined ? { reader: (h) => localReader(h, o.dir) } : {}),
      }),
      whenPaused: true,
    },
    { module: viewsModule(), whenPaused: true },
    // A model of another company answers the same question, when the owner asks for it (L96). Nobody asks in the copy of a
    // daemon that waits.
    ...(o.waits === undefined ? [{ module: secondOpinionModule(), whenPaused: true as const }] : []),
    // Nothing grows old in the copy of a daemon that waits.
    ...(o.waits === undefined
      ? [{ module: retentionModule({ dir: o.dir }), whenPaused: true as const }]
      : []),
    {
      module: updateModule({
        ...{ dir: o.dir, waits: o.waits ?? null, shutdown: o.shutdown, judged },
        version: () => o.link().health.appVersion,
        ...(o.web?.ca === undefined ? {} : { ca: o.web.ca }),
        ...(o.proves === undefined ? {} : { proves: o.proves }),
        ...(o.ages === undefined ? {} : { ages: o.ages }),
        ...(o.freeForUpdate === undefined ? {} : { free: o.freeForUpdate }),
        ...(o.trialMs === undefined ? {} : { trialMs: o.trialMs }),
      }),
      whenPaused: true,
    },
    // What a new version brings to the bots that are there (L95b), once the update says that the version stays.
    ...(o.waits === undefined ? [{ module: shippedModule(), whenPaused: true as const }] : []),
    // The place to try things, on a copy of the data (L95d). A purge ends it also during a pause.
    ...(o.waits === undefined
      ? [
          {
            module: tryModule({ dir: o.dir, version: () => o.link().health.appVersion, ...o.tries }),
            whenPaused: true as const,
          },
        ]
      : [{ module: noTryModule({ root: o.waits.root }), whenPaused: true as const }]),
    // The switches of the parts that are on trial (L95b).
    ...(o.waits === undefined ? [{ module: featuresModule(), whenPaused: true as const }] : []),
    {
      module: gatewayModule({
        // The link looks for its socket in the data folder itself, also while the rest works on a copy of it.
        listener: waysIn({ run: join(o.waits?.root ?? o.dir.root, 'run'), address: o.address }),
        release: BUILD_KIND === 'release',
        ...(o.waits === undefined ? {} : { only: { routes: OPEN_WHILE_WAITING, why: waitsForWord } }),
      }),
      // It serves then too, and has the notices begin at once. The trial of a new build waits for them.
      whenPaused: true,
    },
    // What waits for the owner is told while paused too. In the copy of a daemon that waits stand notices that went out
    // long ago, and nobody is told anything twice.
    ...(o.waits === undefined ? [{ module: pushModule({ apple: o.apple }), whenPaused: true as const }] : []),
  ];
  /**
   * What works during a pause, and in the trial of a new build everything, but for the part that judges, and the house: a
   * hub that is off undoes no update.
   */
  function judged(inTrial: boolean): string[] {
    return entries.flatMap(({ whenPaused, module: { name } }) =>
      (inTrial || whenPaused === true) && name !== 'update' && name !== 'house' ? [name] : [],
    );
  }
  return entries;
};

/** The few parts that say what is wrong when the others do not come up (R-542). `root`: the data folder itself. */
export const rescueModules = (o: {
  root: string;
  dir: DataDir;
  redactor: Redactor;
  address: Address | null;
  link: () => HelperLink;
  shutdown: () => void;
  parts: () => Health[];
}): ModuleEntry[] => [
  { module: storeModule(o), whenPaused: true },
  { module: helperModule({ ...o, rescues: true }), whenPaused: true },
  { module: installationModule({ ...o, rescues: true }), whenPaused: true },
  { module: rescueModule({ root: o.root, version: () => o.link().health.appVersion }), whenPaused: true },
  { module: noTryModule({ root: o.root }), whenPaused: true },
  {
    module: gatewayModule({
      ...{
        listener: waysIn({ run: join(o.root, 'run'), address: o.address }),
        release: BUILD_KIND === 'release',
      },
      only: { routes: OPEN_IN_RESCUE, why: inRescue },
    }),
    whenPaused: true,
  },
];
