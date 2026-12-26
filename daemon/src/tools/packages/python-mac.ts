import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { arch, release } from 'node:os';
import { join } from 'node:path';

/** The Python that a job gets, as far as it decides which file of a package fits. */
export interface PythonHere {
  /** `3.9.6` */
  full: string;
  /** The number of macOS: `27`. */
  macos: number;
  machine: 'arm64' | 'x86_64';
}

const SYSTEM = '/System/Library/CoreServices/SystemVersion.plist';
/** The number of this macOS. Zero lets no file through that is made for one. */
const macosHere = (): number =>
  Number(/<key>ProductVersion<\/key>\s*<string>(\d+)/.exec(readFileSync(SYSTEM, 'utf8'))?.[1] ?? 0);

/** Read from the folder of the developer tools; nothing is started for it. Null: there is no Python. */
export function pythonHere(developer: string | null): PythonHere | null {
  if (developer === null) return null;
  const programs = join(developer, 'usr/bin');
  try {
    const minor = readdirSync(programs)
      .map((name) => /^python3\.(\d+)$/.exec(name)?.[1])
      .find((x) => x !== undefined);
    if (minor === undefined) return null;
    return {
      full: fullVersion(join(programs, `python3.${minor}`)) ?? `3.${minor}.0`,
      macos: macosHere(),
      machine: arch() === 'arm64' ? 'arm64' : 'x86_64',
    };
  } catch {
    return null;
  }
}
/** `…/Versions/3.9/bin/python3.9` has the list of its framework two folders above it. */
function fullVersion(program: string): string | null {
  try {
    const list = readFileSync(join(realpathSync(program), '../../Resources/Info.plist'), 'latin1');
    // It is a binary list, which keeps its texts as they are: "3.9.6, (c) 2001-2019 Python Software Foundation."
    return /(3\.\d+\.\d+), \(c\)/.exec(list)?.[1] ?? null;
  } catch {
    return null;
  }
}

/** What the conditions of a package ask about (PEP 508). */
export function markersOf(p: PythonHere): Record<string, string> {
  return {
    ...{ python_version: p.full.split('.').slice(0, 2).join('.'), python_full_version: p.full },
    ...{ os_name: 'posix', sys_platform: 'darwin', platform_system: 'Darwin', platform_machine: p.machine },
    ...{ platform_release: release(), platform_version: '', extra: '' },
    ...{ implementation_name: 'cpython', implementation_version: p.full },
    platform_python_implementation: 'CPython',
  };
}

/** `name-1.0-py3-none-any.whl`, with a build number between the version and the rest at times. */
const WHEEL = /^([\w.]+)-([\w.!+]+)(?:-(\d\w*))?-([\w.]+)-([\w.]+)-([\w.]+)\.whl$/;
export interface Wheel {
  name: string;
  version: string;
  python: string[];
  abi: string[];
  platform: string[];
}
export function wheelOf(file: string): Wheel | null {
  const [, name, version, , python, abi, platform] = WHEEL.exec(file) ?? [];
  if (name === undefined || version === undefined) return null;
  const tags = (x = ''): string[] => x.split('.');
  return { name, version, python: tags(python), abi: tags(abi), platform: tags(platform) };
}

/** How well a file fits, or null when it does not. One made for exactly this Python is the best. */
export function fitOf(w: Wheel, p: PythonHere): number | null {
  const minor = Number(p.full.split('.')[1]);
  const isMac = w.platform.some((tag) => {
    const [, major, machine] = /^macosx_(\d+)_\d+_(\w+)$/.exec(tag) ?? [];
    return Number(major) <= p.macos && (machine === p.machine || machine === 'universal2');
  });
  if (!isMac && !w.platform.includes('any')) return null;
  const isOurs = w.python.includes(`cp3${minor}`);
  if (isOurs && w.abi.includes(`cp3${minor}`)) return 4;
  const older = w.python.some((tag) => Number(/^cp3(\d+)$/.exec(tag)?.[1] ?? Infinity) <= minor);
  if (older && w.abi.includes('abi3')) return 3;
  const plain = isOurs || w.python.some((tag) => tag === 'py3' || tag === `py3${minor}`);
  return plain && w.abi.includes('none') ? (isMac ? 2 : 1) : null;
}
