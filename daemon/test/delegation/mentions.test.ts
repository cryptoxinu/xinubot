import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calledIn } from '../../src/bots/delegation/mentions.ts';

const BOTS = [
  { slug: 'primary', name: 'Xinu' },
  { slug: 'chef', name: 'Chef' },
  { slug: 'sous', name: 'Chef de Partie' },
  { slug: 'doc-1', name: 'Frau Müller' },
  { slug: 'doc-2', name: 'frau müller' },
];
const called = (words: string): string[][] => calledIn(words, BOTS).map((same) => same.map((b) => b.slug));

test('mentions: a name counts where the owner calls somebody, whole and in any case', () => {
  for (const words of [
    '@Chef what now?',
    'and you, @chef?',
    'What does (@CHEF) say',
    '@Chef.',
    '@Chef: go',
    '@Chef, go',
  ])
    assert.deepEqual(called(words), [['chef']], words);
  assert.deepEqual(called('@Chef de Partie, and @chef'), [['sous'], ['chef']]);
  assert.deepEqual(called('@Chef @chef'), [['chef']]);
  assert.deepEqual(called('@doc-1 or @Frau Müller'), [['doc-1'], ['doc-1', 'doc-2']]);
});

test('mentions: a queued choice keeps its slug when a longer name appears before delivery', () => {
  const maps = { slug: 'maps', name: 'Maps' };
  const queued = '@[maps] help me';
  assert.deepEqual(calledIn(queued, [maps]), [[maps]]);
  const helper = { slug: 'helper', name: 'Maps Help' };
  const bots = [maps, helper];
  assert.deepEqual(calledIn(queued, bots), [[maps]]);
  assert.deepEqual(calledIn('@Maps, help me', bots), [[maps]]);
  assert.deepEqual(calledIn('@Maps help me', bots), [[helper]]);
});

test('mentions: only the chosen slug can answer, even if a display name copies the brackets', () => {
  const maps = { slug: 'maps', name: 'City Guide' };
  const others = [
    { slug: 'atlas', name: 'Maps' },
    { slug: 'copy', name: '[maps]' },
    { slug: 'longer', name: '[maps] Help' },
  ];
  assert.deepEqual(calledIn('@[maps] help me', [...others, maps]), [[maps]]);
  assert.deepEqual(calledIn('@[maps] help me', others), []);
});

test('mentions: choices and typed names share boundaries, order and deduplication', () => {
  assert.deepEqual(called('Ask @[doc-2], @Chef and @[chef].'), [['doc-2'], ['chef']]);
  assert.deepEqual(called('me@[chef] /@[chef] @[chef].example @[chef]s @[chef'), []);
});

test('mentions: an address, a path, a longer word and an unknown name call nobody', () => {
  for (const words of [
    'mail me@chef.example and a@Chef',
    'see https://example.org/@chef',
    '@chef.example is a site',
    '@Chefs and @chef_2 and @chef-3',
    '@Nobody @ chef Chef',
    '',
  ])
    assert.deepEqual(called(words), [], words);
});
