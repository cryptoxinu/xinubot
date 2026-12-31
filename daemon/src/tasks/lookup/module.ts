import { onRunOver } from '../../engine/registry.ts';
import { labelsOfRun } from '../../bots/delegation/answer.ts';
import { type Reader, readRun } from '../../engine/rows.ts';
import type { DaemonModule } from '../../host.ts';
import { idMaker } from '../../ids.ts';
import { registerFacts } from '../../policy/registries.ts';
import { outlineLinks } from '../../tools/browser/browser-tool.ts';
import type {} from '../../vault/use/port.ts';
import { registerLinks } from '../../web/address-record.ts';
import { Http } from '../../web/http.ts';
import { Comparisons } from '../compare/make.ts';
import { DayRates } from '../compare/rates.ts';
import { taskRunsOf } from '../pick/runs.ts';
import { SITES, type SiteEntry, siteNamed } from '../sites/list.ts';
import { taskOf } from '../teach/files.ts';
import { Desk } from './desk.ts';
import { isPlannedAt } from './planned.ts';
import { LOOKUP_TOOL, lookupTool } from './tool.ts';

export interface LookupOptions {
  /** For tests: who signed the certificates of their sites, and what is known of these. */
  ca?: string;
  sites?: readonly SiteEntry[];
}

/** The places of a taught task are looked up, and what stands there is compared (L89d). Nothing is booked or paid here. */
export function lookupModule({ ca, sites = SITES }: LookupOptions = {}): DaemonModule {
  let desk: Desk | null = null;
  let unhook: (() => void) | null = null;
  let comparisons: Comparisons | null = null;
  return {
    name: 'task-lookup',
    core: false,
    requires: ['homeRepo', 'toolRegistry', 'policy', 'blobs'],
    wire(h) {
      const { clock } = h;
      const store = () => h.store;
      const blobs = () => h.port('blobs');
      const view = (r: Reader) => h.port('homeRepo').view(r);
      const http = new Http({
        ...{ dialer: () => h.port('guardedDialer'), clock },
        ...(ca === undefined ? {} : { ca }),
      });
      const made = new Desk({
        ...{ clock, store, blobs, view, sites },
        browser: () => h.port('signInBrowser'),
        labels: (r, runId) => labelsOfRun(r, readRun(r, runId)),
        failed: (what, e) => h.log.error(what, e),
      });
      desk = made;
      const all = new Comparisons({
        ...{ clock, store, blobs, view },
        cards: () => h.optional('viewCards'),
        rates: new DayRates({
          ...{ clock, http: () => http },
          failed: (e) => h.log.error('tasks.rates', e),
        }),
      });
      comparisons = all;

      h.provide('taskPlaces', () => ({
        siteOf(name) {
          const entry = siteNamed(sites, name);
          return entry === null ? null : { origin: entry.origin };
        },
      }));
      h.extend('signInBrowser', (b) => {
        // The browser asks for every text that is typed: it is the owner's order only at its own site (rule 52).
        b.registerPlanned((runId, origin, text) =>
          h.store.readTx((r) =>
            taskRunsOf(r, runId).some((row) => {
              const task = taskOf(view(r), row.bot, row.task);
              return task !== null && isPlannedAt({ task, inputs: row.inputs }, origin, text);
            }),
          ),
        );
      });
      const tool = lookupTool({
        ...{ clock, newId: idMaker(clock), store, blobs, desk: made, sites, comparisons: all },
        browser: () => h.optional('signInBrowser'),
        codes: () => h.optional('vaultCodes'),
        async scrub(runId, text) {
          const { id, rootId } = h.store.readTx((r) => readRun(r, runId));
          const clean = await h.port('vaultUse').scrub({ id, rootId }, [{ type: 'text', text }]);
          return clean.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');
        },
      });
      h.extend('toolRegistry', (r) => r.register(tool));
      registerFacts(LOOKUP_TOOL, 'open', ['address']);
      registerFacts(LOOKUP_TOOL, '*', []);
      // Where a page of results leads is no way that the owner has chosen.
      registerLinks(LOOKUP_TOOL, outlineLinks, { opens: false });

      onRunOver((t, runId) => {
        try {
          t.savepoint(() => {
            made.over(t, runId);
            all.over(t, runId);
          });
        } catch (e) {
          h.log.error('tasks.lookup_over', e, { run: runId });
        }
      });
    },
    work(h) {
      unhook ??= h.store.onCommit((events) => {
        const bots = new Set(
          events.flatMap(({ type, payload }) => {
            const { bot } = payload as { bot?: unknown };
            return (type === 'home.changed' || type === 'bot.changed') && typeof bot === 'string'
              ? [bot]
              : [];
          }),
        );
        for (const bot of bots)
          try {
            h.store.tx((t) => {
              comparisons?.redraw(t, bot);
            });
          } catch (e) {
            h.log.error('tasks.lookup_redraw', e);
          }
      });
      return Promise.resolve();
    },
    stop() {
      unhook?.();
      unhook = null;
      desk?.stop();
      return Promise.resolve();
    },
  };
}
