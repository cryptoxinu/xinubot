import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { parse as fromYaml } from 'yaml';
import {
  type CommandClass,
  type CommandReport,
  classify,
  prefixMatches,
} from '../../src/tools/shell/classify.ts';
import { type ShellParser, shellParser } from '../../src/tools/shell/parse.ts';
import { randomFrom } from '../support/temp-store.ts';

const CORPUS = fromYaml(
  readFileSync(join(import.meta.dirname, '../fixtures/commands.yaml'), 'utf8'),
) as Record<CommandClass, string[]>;
let parse: ShellParser;
before(async () => {
  parse = await shellParser();
});
const of = (command: string): CommandReport => classify(command, parse);

test('command_corpus.classes', () => {
  const wrong = Object.entries(CORPUS).flatMap(([wanted, commands]) =>
    commands.filter((c) => of(c).class !== wanted).map((c) => `${wanted}, not ${of(c).class}: ${c}`),
  );
  assert.deepEqual(wrong, []);
  assert.ok(Object.values(CORPUS).flat().length >= 100);
});

test('command_corpus.spelled_otherwise', () => {
  const random = randomFrom(35);
  /** The same word as bash reads it, written in another way. */
  const spell = (word: string): string => {
    if (!/^[\w./-]+$/.test(word)) return word;
    const cut = 1 + random(word.length);
    return [
      () => `'${word}'`,
      () => `"${word}"`,
      () => `${word.slice(0, cut)}''${word.slice(cut)}`,
      () => `"${word.slice(0, cut)}"${word.slice(cut)}`,
      () => (/[a-z]/i.test(word[0] ?? '') ? `\\${word}` : word),
      () => word,
    ][random(6)]?.() as string;
  };
  for (const [wanted, commands] of Object.entries(CORPUS))
    for (const command of commands) {
      // Only where every blank stands between two words.
      if (/['"$<`(;{&|!=]|^(?:if|for)/.test(command)) continue;
      for (let n = 0; n < 5; n++) {
        const other = command.split(' ').map(spell).join([' ', '  ', '\t', ' \\\n '][random(4)]);
        assert.equal(of(other).class, wanted, other);
      }
    }
});

test('commands.more_rights_are_found_everywhere', () => {
  for (const c of [
    'x=$(sudo id)',
    'cat <<E\n$(sudo id)\nE',
    'cat <<E | sudo sh\nhi\nE',
    'diff <(sudo cat a) b',
    'f() { sudo ls; }; f',
    'while true; do sudo ls; done',
    'case x in x) sudo ls;; esac',
    'ls > "$(sudo id)"',
    'bash <<< "sudo ls"',
    "bash <<'E'\nsudo ls\nE",
    'echo "a $(echo "$(sudo id)")"',
    'A=1 sudo ls',
    'time sudo ls',
    'command sudo ls',
    'exec -a x sudo ls',
    '[[ -n $(sudo id) ]]',
    '(( $(sudo id) ))',
    'arr=(a $(sudo id))',
  ])
    assert.equal(of(c).class, 'refuse', c);
});

test('packages.named', () => {
  const named = (c: string): string[] =>
    of(c).packages.map((p) => [p.manager, p.name, p.version ?? '?', p.source].join(' '));
  for (const [command, ...wanted] of [
    ['npm install left-pad', 'npm left-pad ? registry.npmjs.org'],
    [
      'npm i -D left-pad@1.3.0 @a/b@2.0.0',
      'npm left-pad 1.3.0 registry.npmjs.org',
      'npm @a/b 2.0.0 registry.npmjs.org',
    ],
    ['npm i left-pad@latest', 'npm left-pad ? registry.npmjs.org'],
    ['npm i left-pad@^1.0.0', 'npm left-pad ? registry.npmjs.org'],
    ['npm i left-pad@1.3.0 --registry=https://r.example', 'npm left-pad 1.3.0 https://r.example'],
    ['npm ci', 'npm everything in package.json ? registry.npmjs.org'],
    ['npx --yes cowsay@1.5.0 hello', 'npx cowsay 1.5.0 registry.npmjs.org'],
    ['pip install -i https://p.example a==1.0 b', 'pip a 1.0 https://p.example', 'pip b ? https://p.example'],
    ['pip install a>=1', 'pip a ? pypi.org'],
    ['python3 -m pip install -r all.txt', 'pip everything in all.txt ? pypi.org'],
    ['pip install https://p.example/a.whl', 'pip https://p.example/a.whl ? https://p.example/a.whl'],
    ['pip install $NAME', 'pip a name that is not written out ? pypi.org'],
    ['gem install rails -v 7.1.0', 'gem rails 7.1.0 rubygems.org'],
    ['go install example.com/t@v1.2.3', 'go example.com/t v1.2.3 proxy.golang.org'],
    ['brew install jq', 'brew jq ? brew.sh'],
  ] as const)
    assert.deepEqual(named(command), wanted, command);
});

test('untrusted_code.starts', () => {
  const starts = (c: string): string[] => of(c).starts;
  for (const [command, file] of [
    ['./in/run.sh', './in/run.sh'],
    ['bash in/run.sh a b', 'in/run.sh'],
    ['bash -x -o pipefail in/run.sh', 'in/run.sh'],
    ['source in/run.sh', 'in/run.sh'],
    ['. ./in/run.sh', './in/run.sh'],
    ['bash < in/run.sh', 'in/run.sh'],
    ['python3 -W ignore -u in/run.py', 'in/run.py'],
    ['node --require ./in/a.js b.js', './in/a.js'],
    ['node --import=./in/a.js b.js', './in/a.js'],
    ['env A=1 nohup bash in/run.sh', 'in/run.sh'],
    ['bash -c "python3 in/run.py"', 'in/run.py'],
    ['find in -name x -exec in/run.sh {} ;', 'in/run.sh'],
    ['awk -f in/run.awk data', 'in/run.awk'],
    ['make -f in/Makefile', 'in/Makefile'],
    ['make -C in', 'in/Makefile'],
    ['make', 'Makefile'],
    ['npm test', 'package.json'],
    ['git status', '.git/config'],
    ['python3 -m tool', 'tool.py'],
  ] as const)
    assert.ok(starts(command).includes(file), `${command}: ${starts(command).join(' ')}`);
  // What a program only reads is no code.
  for (const c of [
    'python3 own.py in/data.csv',
    'cat in/run.sh',
    "awk '{print}' in/run.sh",
    'jq .a in/x.json',
  ])
    assert.ok(!starts(c).some((s) => s.startsWith('in/')), c);
});

test('untrusted_code.opaque', () => {
  for (const c of [
    'cat in/run.sh | bash',
    'base64 -d in/x | sh',
    'cat in/x | python3',
    'cat in/x | python3 -',
    'eval "$(cat in/run.sh)"',
    'bash -c "$(cat in/run.sh)"',
    'bash $FILE',
    'for f in in/*.sh; do bash $f; done',
    'ls in | xargs bash',
    'find in -exec bash {} +',
    '$(echo bash) in/run.sh',
    'source /dev/stdin <<< $X; source $Y',
    'cat in/x | while read l; do bash; done',
    "env -S 'bash in/run.sh'",
    'bash in/ru\\\nn.sh',
    "echo 'open",
    'cat <<E | bash\n$(cat in/run.sh)\nE',
  ])
    assert.ok(of(c).opaque, c);
  for (const c of ['cat a | sort', 'python3 a.py', 'bash -c "ls"', 'ls \\\n  -la', 'cat a | python3 own.py'])
    assert.ok(!of(c).opaque, c);
});

test('prefix_grant.one_simple_command', () => {
  assert.deepEqual(of('git "log" -n5').argv, ['git', 'log', '-n5']);
  for (const c of [
    'git log | cat',
    'git log; rm x',
    'git log && ls',
    'git log > x',
    'A=1 git log',
    'git log $(ls)',
    'git log $X',
    'git log *',
    'git log &',
    '(git log)',
    '! git log',
    'git log <<< x',
    'git log\nrm x',
  ])
    assert.equal(of(c).argv, null, c);
  assert.ok(prefixMatches(['git', 'log'], ['git', 'log', '-n5']));
  assert.ok(!prefixMatches(['git', 'lo'], ['git', 'log']));
  assert.ok(!prefixMatches(['git', 'log'], ['git']));
  assert.ok(!prefixMatches([], ['git']));
});
