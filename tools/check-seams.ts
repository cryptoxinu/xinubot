import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { ROOT, isMain, report, type Finding } from './src/lib.ts';

/** The one folder that may tell the platforms apart. */
const COMPAT = 'apps/shared/Packages/XinuPlatform/Sources/Compat/';

/** The files of the shared packages that ship; tests may ask where they run. */
const SHIPPED = /^apps\/shared\/Packages\/[^/]+\/(?!Tests\/|\.build\/).*\.swift$/;

const RULES: readonly { rule: string; pattern: RegExp; isAllowed?: (file: string) => boolean }[] = [
  {
    rule: 'platform',
    pattern: /^\s*#(?:else)?if\b.*\b(?:os|canImport|targetEnvironment)\s*\(/,
    isAllowed: (file) => file.startsWith(COMPAT),
  },
  {
    rule: 'platform',
    pattern: /^\s*(?:@\w+\s+|public\s+|internal\s+)*import\s+(?:\w+\s+)?(?:UIKit|AppKit)\b/,
    isAllowed: (file) => file.startsWith(COMPAT),
  },
  // Nothing in an app of the owner waits for a connection.
  { rule: 'listener', pattern: /\b(?:NWListener|NetworkListener|ServerSocket|CFSocketCreate)\b/ },
];

/** Every line of a shared package that names a platform outside the seam, or opens a port. */
export function checkSeams(root: string): Finding[] {
  const packages = join(root, 'apps', 'shared', 'Packages');
  if (!existsSync(packages)) return [];
  const findings: Finding[] = [];
  for (const entry of readdirSync(packages, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    const file = relative(root, path);
    if (!entry.isFile() || !SHIPPED.test(file)) continue;
    readFileSync(path, 'utf8')
      .split('\n')
      .forEach((text, index) => {
        if (/^\s*\/\//.test(text)) return;
        for (const { rule, pattern, isAllowed } of RULES) {
          if (pattern.test(text) && isAllowed?.(file) !== true)
            findings.push({ rule, file, line: index + 1 });
        }
      });
  }
  return findings;
}

if (isMain(import.meta.url)) report('check:seams', checkSeams(process.argv[2] ?? ROOT));
