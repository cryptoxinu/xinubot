import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { manifestText, readSystem } from '../../src/systems/manifest.ts';
import { packagesText } from '../../src/systems/packages.ts';
import { requireNoValue } from '../../src/vault/file-text.ts';
import { PASSWORD } from '../support/home-lab.ts';
import { codeIs } from '../support/temp-store.ts';

// Two files of a system that code writes: they read like secrets and hold none, and a real one is found in them as before.

const FOLDER = 'bots/primary/systems/rates';
const reads = (name: string, text: string): void =>
  requireNoValue({ isKept: () => false }, `${FOLDER}/${name}`, text);
const isRefused = (name: string, text: string): void =>
  assert.throws(() => reads(name, text), codeIs('invalid_argument'));

test('system_files.packages: the digests of packages are no passwords, and a password beside them is one', () => {
  const digest = `sha512-${createHash('sha512').update('a package').digest('base64')}`;
  const pinned = (name: string) => ({
    ...{ name, version: '1.0.0', integrity: digest, published: '2026-01-05' },
    at: [`node_modules/${name}`],
  });
  const text = packagesText([pinned('tiny-sum'), { ...pinned('password-prompt'), calledAs: 'prompt' }]);
  reads('packages.json', text);
  isRefused('packages.json', text.replace('1.0.0', `password ${PASSWORD}`));
  // Another form is another file, and nothing of it is left out.
  isRefused('packages.json', text.replace('  "name"', '  "note": "ours",\n  "name"'));
  isRefused('notes.json', text);
});

test('system_files.credential: the name of a key and its header are no key, and a password there is one', () => {
  const withKey = (label: string, purpose = 'Tells the rate'): string =>
    manifestText(
      readSystem({
        ...{
          name: 'Rates',
          slug: 'rates',
          space: 'personal',
          purpose,
          runtime: { language: 'js' },
          inputs: [],
        },
        steps: [
          { name: 'pull', run: [['node', 'src/pull.mjs']], trigger: { kind: 'manual' }, delivery: 'inbox' },
        ],
        uses: ['X-Api-Key', 'Authorization'].map((header, i) => ({
          ...{ name: `line${i}`, origin: 'https://api.example.com' },
          credential: { label, place: { header } },
          operation: { method: 'GET', pathPrefix: '/v1/' },
        })),
      }),
    );
  reads('system.json', withKey('Example key'));
  isRefused('system.json', withKey(`password ${PASSWORD}`));
  isRefused('system.json', withKey('Example key', `The wifi password is ${PASSWORD}`));
  // A block of another form was not written by code, so its lines are not read one by one.
  const more = `"label": "Example key",\n        "password":\n          "${PASSWORD}",`;
  isRefused('system.json', withKey('Example key').replace('"label": "Example key",', more));
});
