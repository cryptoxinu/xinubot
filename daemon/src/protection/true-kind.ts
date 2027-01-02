import { extname } from 'node:path';

/** What a file is by its bytes. `program`: a computer would run it. */
export type TrueKind = 'program' | 'script' | 'disk_image' | 'package' | 'macros' | 'test_virus' | 'other';
export interface FileLook {
  kind: TrueKind;
  /** Its name says that it is a document, a picture or data, and it is not. */
  isDisguised: boolean;
  /** It is an archive, and what it is stands in there. */
  isInside?: true;
  /** The media type that its bytes prove. Undefined: they prove none. */
  mediaType?: string;
}

const at = (data: Uint8Array, from: number, to: number): string =>
  Buffer.from(data.subarray(from, to)).toString('latin1');
const MACHINE = new Set(['feedface', 'feedfacf', 'cefaedfe', 'cffaedfe', 'cafebabe', 'cafebabf', '7f454c46']);
/** The string that the makers of virus scanners agreed on for tests. It is harmless, and written here in two halves. */
const TEST_STRING = ['X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-', 'STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'].join('');
/** Of the start of a file: what stands further in was not put there for a scanner. */
const START = 4096;

const RUNS = new Set([
  ...['.app', '.command', '.tool', '.sh', '.bash', '.zsh', '.csh', '.ksh', '.py', '.pl', '.rb', '.php'],
  ...['.scpt', '.scptd', '.applescript', '.workflow', '.action', '.terminal', '.js', '.jse', '.vbs', '.vbe'],
  ...['.wsf', '.hta', '.ps1', '.bat', '.cmd', '.jar', '.webloc', '.inetloc', '.fileloc', '.url', '.lnk'],
  ...['.mobileconfig', '.shortcut', '.osax', '.kext', '.prefpane', '.saver', '.qlgenerator', '.desktop'],
]);
const PROGRAMS = new Set([
  '.exe',
  '.com',
  '.scr',
  '.msi',
  '.dll',
  '.dylib',
  '.so',
  '.bin',
  '.o',
  '.apk',
  '.ipa',
]);
const IMAGES = new Set(['.dmg', '.iso', '.img', '.sparseimage', '.sparsebundle', '.cdr', '.toast', '.vhd']);
const PACKAGES = new Set(['.pkg', '.mpkg', '.deb', '.rpm', '.xip']);
const WITH_MACROS = new Set([
  '.docm',
  '.dotm',
  '.xlsm',
  '.xltm',
  '.xlam',
  '.xlsb',
  '.pptm',
  '.potm',
  '.ppsm',
]);

/** Source text that can begin with the line by which a shell starts it. Without that line it is a text like any other. */
const SOURCE = new Set([
  ...['.mjs', '.cjs', '.ts', '.mts', '.cts', '.tsx', '.jsx', '.fish', '.awk', '.sed', '.tcl', '.lua', '.r'],
  ...['.jl', '.swift', '.kts', '.groovy', '.exs', '.nu', '.bats', '.raku', '.scala', '.hs', '.ml', '.go'],
]);
/** What one double click on an unpacked file starts. The scripts of a project in an archive are ordinary. */
const STARTED = new Set([
  ...['.command', '.tool', '.terminal', '.scpt', '.scptd', '.applescript', '.workflow', '.pkg', '.mpkg'],
  ...['.dmg', '.mobileconfig', '.exe', '.scr', '.msi', '.com', '.bat', '.cmd'],
  ...['.vbs', '.vbe', '.jse', '.wsf', '.hta', '.lnk', '.jar'],
]);

/** The ends of a name that a reader takes for the kind of a file. A long blank row pushes the real one out of sight. */
const endOf = (name: string): string => extname(name.replaceAll(/[\p{Cf}\p{Cc}]/gu, '').trim()).toLowerCase();

/** Two letters are no proof: the place that they name has to begin with the mark of a program. */
function isOfWindows(data: Uint8Array): boolean {
  if (at(data, 0, 2) !== 'MZ' || data.length < 64) return false;
  const there = Buffer.from(data.subarray(0, 64)).readUInt32LE(60);
  return at(data, there, there + 2) === 'PE';
}
function byBytes(data: Uint8Array): Pick<FileLook, 'kind' | 'mediaType'> {
  const head = at(data, 0, START);
  const hex = Buffer.from(data.subarray(0, 4)).toString('hex');
  if (head.startsWith(TEST_STRING)) return { kind: 'test_virus' };
  if (MACHINE.has(hex) || isOfWindows(data))
    return { kind: 'program', mediaType: 'application/octet-stream' };
  if (/^\ufeff?#!\s*\//.test(head) || head.startsWith('\xef\xbb\xbf#!/')) return { kind: 'script' };
  if (head.startsWith('FasdUAS')) return { kind: 'script' };
  if (hex === '78617221' || head.startsWith('!<arch>\n')) return { kind: 'package' };
  // The mark of a disk image of Apple stands in its last 512 bytes, and that of a disc 32 KB in.
  if (at(data, data.length - 512, data.length - 508) === 'koly' || at(data, 32769, 32774) === 'CD001')
    return { kind: 'disk_image', mediaType: 'application/octet-stream' };
  if (hex === '504b0304') return ofZip(data);
  // An old document of Office with a project of macros names that part in letters of two bytes.
  if (hex === 'd0cf11e0')
    return { kind: Buffer.from(data).includes(Buffer.from('_VBA_PROJECT', 'utf16le')) ? 'macros' : 'other' };
  if (head.startsWith('%PDF-')) return { kind: 'other', mediaType: 'application/pdf' };
  if (head.startsWith('\x89PNG\r\n')) return { kind: 'other', mediaType: 'image/png' };
  if (head.startsWith('\xff\xd8\xff')) return { kind: 'other', mediaType: 'image/jpeg' };
  if (/^GIF8[79]a/.test(head)) return { kind: 'other', mediaType: 'image/gif' };
  return { kind: 'other' };
}

/** The names of a zip stand in it as they are, also when their files are packed. */
function ofZip(data: Uint8Array): Pick<FileLook, 'kind' | 'mediaType'> {
  const all = Buffer.from(data);
  if (all.includes('vbaProject.bin')) return { kind: 'macros' };
  if (/^META-INF\//.test(at(data, 30, 60)) && all.includes('.class')) return { kind: 'program' };
  return all.includes('.app/Contents/MacOS/') ? { kind: 'program' } : { kind: 'other' };
}

const MOST_ENTRIES = 20_000;
/** The names in an archive, as its own list of them has them. */
function namesIn(data: Uint8Array): string[] {
  const [all, names] = [Buffer.from(data), [] as string[]];
  for (let from = 0; names.length < MOST_ENTRIES; from += 46) {
    from = all.indexOf('PK\x01\x02', from, 'latin1');
    if (from < 0 || from + 46 > all.length) break;
    names.push(all.toString('utf8', from + 46, from + 46 + all.readUInt16LE(from + 28)));
  }
  return names;
}
/** What the first thing in an archive is that a double click would start. */
function startedIn(data: Uint8Array): TrueKind {
  // What macOS keeps beside each file has its name, too.
  const ends = namesIn(data).flatMap((name) => (name.startsWith('__MACOSX/') ? [] : [endOf(name)]));
  const first = ends.find((end) => STARTED.has(end));
  return first === undefined ? 'other' : byName(first);
}

/** What the end of a name promises, where a computer would run or open it as a program. */
function byName(end: string): TrueKind {
  if (PROGRAMS.has(end)) return 'program';
  if (RUNS.has(end)) return 'script';
  if (IMAGES.has(end)) return 'disk_image';
  if (PACKAGES.has(end)) return 'package';
  return WITH_MACROS.has(end) ? 'macros' : 'other';
}

/**
 * What came from outside, by what it is and not by what it is called. It knows what kind of thing a file is. It does not
 * know whether a program is good, and says nothing of a document that uses a fault of the program which opens it.
 */
export function lookAt(name: string, data: Uint8Array): FileLook {
  const [found, end] = [byBytes(data), endOf(name)];
  const said = byName(end);
  // An archive that holds a program is an archive all the same, and says so.
  const isArchive = end === '.zip' && at(data, 0, 2) === 'PK';
  const within = isArchive && found.kind === 'other' ? startedIn(data) : found.kind;
  const kind = within === 'other' ? said : within;
  const isRun = kind !== 'other';
  const isHonest =
    said !== 'other' || end === '' || isArchive || (found.kind === 'script' && SOURCE.has(end));
  const hidesEnd =
    said !== 'other' &&
    /\.(?:pdf|docx?|xlsx?|pptx?|jpe?g|png|gif|txt|csv|zip)[\s._-]*\.[a-z0-9]+$/i.test(name);
  const turnsRound = /[\u202a-\u202e\u2066-\u2069]/u.test(name);
  return {
    kind,
    isDisguised: isRun && (!isHonest || hidesEnd || turnsRound),
    ...(isArchive && isRun ? { isInside: true as const } : {}),
    ...(found.mediaType === undefined ? {} : { mediaType: found.mediaType }),
  };
}

export const KIND_WORDS: Readonly<Record<Exclude<TrueKind, 'other'>, string>> = {
  ...{ program: 'a program', script: 'a script', disk_image: 'a disk image', package: 'an installer' },
  ...{ macros: 'a document with macros', test_virus: 'a file that scanners know as a virus' },
};
