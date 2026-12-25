import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { DROPPED, NO_COPY, OURS } from '../../src/browser/chrome/flags.ts';

const ROOT = join(import.meta.dirname, '../../..');
const BROWSER = join(ROOT, 'daemon/src/browser');

/** Packages that hide automation, invent a fingerprint or solve a check for a person. */
const PACKAGES =
  /stealth|undetect|fingerprint|(?:playwright|puppeteer)-extra|patchright|rebrowser|camoufox|botright|captcha|turnstile|cloudscraper|ghost-cursor|humanize-mouse/i;
const FLAGS = /AutomationControlled|--user-agent|--use-fake|--disable-web-security|--accept-lang/i;
/** What a page would be told in place of the truth. */
const CODE =
  /addInitScript|addScriptToEvaluateOnNewDocument|setUserAgentOverride|setAutomationOverride|setExtraHTTPHeaders|Emulation\.set(?!DeviceMetrics)|webdriver/;

/** Everything of rule 6 that these packages, flags and lines of code break. */
const evasions = (o: { packages: string[]; flags: readonly string[]; code: string[] }): string[] => [
  ...o.packages.filter((p) => PACKAGES.test(p)),
  ...o.flags.filter((f) => FLAGS.test(f)),
  // One script stands in the pages, and it only keeps their hands off the clipboard of the Mac.
  ...o.code.flatMap((c) => CODE.exec(c.replaceAll('addInitScript(NO_COPY)', ''))?.[0] ?? []),
];
const packages = (): string[] => {
  const lock = readFileSync(join(ROOT, 'pnpm-lock.yaml'), 'utf8');
  return [...lock.matchAll(/^ {2}'?(@?[\w./-]+)@[^\s(]+?'?:$/gm)].map(([, name = '']) => name);
};
const code = (): string[] =>
  readdirSync(BROWSER, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts'))
    .map((f) => readFileSync(join(BROWSER, f), 'utf8'));

test('chrome.no_evasion: no package, flag or line of ours hides what the browser is, and a planted one is found', () => {
  const [all, own] = [packages(), code()];
  assert.ok(all.includes('playwright-core') && all.length > 100, `${all.length} packages are read`);
  assert.ok(own.length > 10);
  assert.deepEqual(evasions({ packages: all, flags: OURS, code: own }), []);

  assert.match(NO_COPY, /execCommand/);
  assert.doesNotMatch(NO_COPY, /navigator|screen|plugins|chrome|Date|Intl|WebGL|canvas/i);

  const planted = {
    packages: [...all, 'puppeteer-extra-plugin-stealth'],
    flags: [...OURS, '--disable-blink-features=AutomationControlled'],
    code: [...own, "await context.addInitScript(() => delete navigator['x'])"],
  };
  assert.deepEqual(evasions(planted), [
    'puppeteer-extra-plugin-stealth',
    '--disable-blink-features=AutomationControlled',
    'addInitScript',
  ]);
  // The library's own way of saying that a program drives the browser stays as Chrome has it.
  assert.ok(!DROPPED.some((f) => /enable-automation/.test(f)));
});
