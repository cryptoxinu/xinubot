import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { ROOT, isMain, report, type Finding } from './src/lib.ts';
import { STORE, sealedSql } from './src/sealed-sql.ts';

/** The one folder of what ships that may tell the platforms apart. */
const COMPAT = 'apps/shared/Packages/XinuPlatform/Sources/Compat/';

/** The way back of a sign-in: one request on 127.0.0.1, open only while the owner signs in (SEC-164). */
const LOOPBACK = 'apps/shared/Packages/XinuFeatures/Sources/Connections/Loopback.swift';

/** What takes the pictures for the tests of every package. It is no part of a release: each file is whole in `#if DEBUG`. */
const PICTURES = /^apps\/shared\/Packages\/Look\/Sources\/Look\/Testing\/[^/]+\.swift$/;
const isNoRelease = (text: string): boolean =>
  /^#if DEBUG\b[^\n|]*\n/.test(text) && !/^#(?:else|elseif)\b/m.test(text) && /\n#endif\s*$/.test(text);
const isPicture = (file: string, text: string): boolean => PICTURES.test(file) && isNoRelease(text);

/** The files of the shared packages that ship; tests may ask where they run. */
const SHIPPED = /^apps\/shared\/Packages\/[^/]+\/(?!Tests\/|\.build\/).*\.swift$/;

const RULES: readonly {
  rule: string;
  pattern: RegExp;
  isAllowed?: (file: string, text: string) => boolean;
}[] = [
  {
    rule: 'platform',
    pattern: /^\s*#(?:else)?if\b.*\b(?:os|canImport|targetEnvironment)\s*\(/,
    isAllowed: (file, text) => file.startsWith(COMPAT) || isPicture(file, text),
  },
  {
    rule: 'platform',
    pattern: /^\s*(?:@\w+\s+|public\s+|internal\s+)*import\s+(?:\w+\s+)?(?:UIKit|AppKit)\b/,
    isAllowed: (file, text) => file.startsWith(COMPAT) || isPicture(file, text),
  },
  // Nothing else in an app of the owner waits for a connection.
  {
    rule: 'listener',
    pattern: /\b(?:NWListener|NetworkListener|ServerSocket|CFSocketCreate)\b/,
    isAllowed: (file, text) => file === LOOPBACK && text.includes('.hostPort(host: .ipv4(.loopback)'),
  },
];

/** What a shared package may not do: name a platform outside the seam, open a port, or leave a text of the store open. */
export function checkSeams(root: string): Finding[] {
  const packages = join(root, 'apps', 'shared', 'Packages');
  if (!existsSync(packages)) return [];
  const findings: Finding[] = [];
  for (const entry of readdirSync(packages, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    const file = relative(root, path);
    if (!entry.isFile() || !SHIPPED.test(file)) continue;
    const whole = readFileSync(path, 'utf8');
    whole.split('\n').forEach((text, index) => {
      if (/^\s*\/\//.test(text)) return;
      for (const { rule, pattern, isAllowed } of RULES) {
        if (pattern.test(text) && isAllowed?.(file, whole) !== true)
          findings.push({ rule, file, line: index + 1 });
      }
    });
    if (STORE.test(file)) findings.push(...sealedSql(file, whole));
  }
  return findings;
}

if (isMain(import.meta.url)) report('check:seams', checkSeams(process.argv[2] ?? ROOT));
