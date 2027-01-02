import { basename, extname } from 'node:path';

/** Users of images and examples: not somebody's machine. */
const PLACEHOLDER_USERS = new Set([
  ...['example', 'me', 'name', 'owner', 'runner', 'shared', 'user', 'username', 'you'],
  ...['app', 'circleci', 'jenkins', 'linuxbrew', 'node', 'root', 'ubuntu', 'vscode'],
]);
const RESERVED_DOMAIN = /(^|\.)(example|test|invalid|localhost|example\.(com|org|net))$/i;
export const NOREPLY = /^([^@\s]+@users\.noreply\.github\.com|noreply@github\.com)$/i;
/** Names in code that end like a host. */
const CODE_LOCAL = /(^|\.)(browser|calendar|date|env|locale|session|storage|timezone)\.local$/i;
const PUBLIC_HOSTS = ['host.docker.internal', 'metadata.google.internal'];

interface ContentRule {
  id: string;
  pattern: RegExp;
  /** Says that a match is harmless. */
  spared?: (match: RegExpExecArray) => boolean;
}

const spareUser = (m: RegExpExecArray): boolean =>
  PLACEHOLDER_USERS.has((m.slice(1).find((g) => g !== undefined) ?? '').toLowerCase());
const spareHost = (m: RegExpExecArray): boolean =>
  /(^|\.)example\./i.test(m[0]) || CODE_LOCAL.test(m[0]) || PUBLIC_HOSTS.includes(m[0].toLowerCase());

const isReservedNumber = (m: RegExpExecArray): boolean => {
  const digits = m[0].replace(/\D/g, '');
  return /^1?\d{3}55501\d\d$/.test(digits) || /^44(2079460|7700900)\d{3}$/.test(digits);
};
/** Digits nobody was given: all the same, or counted up. */
const isMadeUp = (m: RegExpExecArray): boolean => /^(?:100)?(?:(\d)\1+|1234567\d*)$/.test(m[1] ?? '');
const isMadeUpTeam = (m: RegExpExecArray): boolean => {
  const id = m[1] ?? '';
  return id !== id.toUpperCase() || /^(.)\1+$|TEAM|EXAMPLE|ABCDE12345/.test(id);
};

/**
 * Each rule looks at one line. An identifier that code could also spell needs its name or its usual place beside it;
 * without that, ordinary code would hit and somebody would switch the check off. Known not to be found: encoded
 * forms, national phone numbers without a plus, public IP addresses, volume names, and what a picture shows.
 */
const CONTENT_RULES: readonly ContentRule[] = [
  {
    id: 'home-path',
    // `/home/file` alone is a route of the daemon; a folder under `/home/<name>/` is somebody's machine.
    pattern:
      /(?:\/Users\\?\/([\w.-]+)|\/home\\?\/([\w.-]+)\\?\/|\bHOME=["']?\/home\/([\w.-]+)|[A-Za-z]:\\{1,2}Users\\{1,2}([\w.-]+))/g,
    spared: spareUser,
  },
  { id: 'home-path', pattern: /%2F(?:Users|home)%2F([\w.-]+)|(?<![\w])-Users-(\w+)-/gi, spared: spareUser },
  { id: 'home-path', pattern: /\/var\/folders\/\w\w\/\w{20,}/g },
  {
    id: 'private-host',
    // After one slash it is part of a path; after two it is the host of an address.
    pattern:
      /(?<![\w.@-]|(?<!\/)\/)(?:[a-z0-9_][\w-]*\.)+(?:ts\.net|local|lan|localdomain|fritz\.box|home\.arpa)(?![\w-]|\.\w|\()/gi,
    spared: spareHost,
  },
  {
    id: 'private-host',
    // These endings are words of code too, so they count only in an address.
    pattern:
      /(?<=:\/\/(?:[^\s/@]*@)?)(?:[a-z0-9_][\w-]*\.)+(?:internal|home|corp|intranet|private)(?![\w-]|\.\w)/gi,
    spared: spareHost,
  },
  {
    id: 'private-ip',
    pattern:
      /(?<![\d.])(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01])|169\.254|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d{1,3}\.\d{1,3}(?![\d.]*\d)(?:\/\d+)?/g,
    // The names of the reserved ranges themselves are public knowledge.
    spared: (m) =>
      ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10', '169.254.0.0/16'].includes(m[0]),
  },
  { id: 'private-ip', pattern: /(?<![\w:])f[cd][0-9a-f]{2}:(?:[0-9a-f]{0,4}:){1,6}[0-9a-f]{1,4}(?![\w:])/gi },
  { id: 'private-ip', pattern: /(?<![\w:])fe80::(?:[0-9a-f]{1,4}:){1,3}[0-9a-f]{1,4}/gi },
  {
    id: 'private-ip',
    // The address of a network card.
    pattern: /(?<![\w:-])(?:[0-9a-f]{2}:){5}[0-9a-f]{2}(?![\w:-])/gi,
    spared: (m) => /^(?:(?:00|ff|aa):){5}/i.test(m[0]) || /^02:(?:00:){4}/.test(m[0]),
  },
  {
    id: 'email',
    pattern: /(?<![\w.+-])[\w.+-]+@((?:[a-z0-9-]+\.)+[a-z]{2,}|localhost)(?![\w-])(:?)/gi,
    // `git@host:` is how a repository is named, and `icon@2x.png` is a picture.
    spared: (m) =>
      RESERVED_DOMAIN.test(m[1] ?? '') ||
      NOREPLY.test(m[0].replace(/:$/, '')) ||
      /^git@.*:$/i.test(m[0]) ||
      /^[23]x\.(?:png|jpe?g|gif|webp|heic)$/i.test(m[1] ?? ''),
  },
  {
    id: 'phone',
    pattern: /(?<![\w+.-])\+\d{1,3}[ .-]?(?:\(\d{1,4}\)[ .-]?)?\d(?:[ .-]?\d){6,12}(?![\w+/=]|[.-]\d)/g,
    spared: isReservedNumber,
  },
  {
    id: 'phone',
    pattern:
      /(?<![\w+/=.-])(?:\([2-9]\d{2}\) ?|(?:1-)?[2-9]\d{2}[ .-])[2-9]\d{2}[ .-]\d{4}(?![\w+/=]|[.-]\d)/g,
    spared: isReservedNumber,
  },
  { id: 'phone', pattern: /\bwa\.me\/\d{8,}/gi, spared: isReservedNumber },
  // Workspace, user, channel, app and message ids of a chat service: a letter and a digit first.
  { id: 'account-id', pattern: /(?<![\w/+=-])[TUWCDGAB]\d[A-Z0-9]{7,9}(?![\w/+=-])/g },
  { id: 'account-id', pattern: /\/(?:archives|client|team|messages)\/[TUWCDGE][A-Z0-9]{8,10}\b/g },
  {
    id: 'account-id',
    pattern:
      /\b(?:chat|user|account|channel|guild|from|peer)_?id["'\x60]?\s*[:=]\s*["'\x60]?-?(\d{6,20})\b/gi,
    spared: isMadeUp,
  },
  { id: 'account-id', pattern: /\b(?:org-[A-Za-z0-9]{24}|acct_[A-Za-z0-9]{16})\b/g },
  { id: 'account-id', pattern: /\barn:aws[\w-]*:[\w-]*:[\w-]*:(\d{12}):/g, spared: isMadeUp },
  // A developer team id is ten capitals and digits. It counts beside its name or before a bundle id.
  {
    id: 'team-id',
    pattern: /\b(?:DEVELOPMENT_TEAM|team_?(?:id|identifier))["'\x60]?\s*[:=]?\s*["'\x60]?([A-Z0-9]{10})\b/gi,
    spared: isMadeUpTeam,
  },
  {
    id: 'team-id',
    pattern: /(?<![\w/+=.-])([A-Z0-9]{10})\.(?:com|io|org|net|dev|app|me|group|ai)\.[\w-]/g,
    spared: isMadeUpTeam,
  },
  { id: 'device-id', pattern: /(?<![\w-])[0-9A-F]{8}-[0-9A-F]{16}(?![\w-])/gi },
  { id: 'device-id', pattern: /\budid\b\W{0,4}[0-9a-f]{40}\b/gi },
  {
    id: 'device-id',
    pattern: /\b(?:udid|hardware[ _-]?uuid)\b\W{0,4}[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi,
  },
  {
    id: 'device-id',
    pattern: /\bserial(?:[ _-]?(?:number|no))?\b["'\x60]?\s*[:=]\s*["'\x60]?(?=[A-Z]*\d)[A-Z0-9]{10,12}\b/gi,
  },
];

/** The rules that a line of text hits, each with every piece of the line that hit it. */
export function textMatches(line: string): Map<string, string[]> {
  const hits = new Map<string, string[]>();
  for (const rule of CONTENT_RULES) {
    for (const m of line.matchAll(rule.pattern)) {
      if (rule.spared?.(m) !== true) hits.set(rule.id, [...(hits.get(rule.id) ?? []), m[0]]);
    }
  }
  return hits;
}

export const textHits = (line: string): string[] => [...textMatches(line).keys()];

const KEY_NAMES =
  /^(id_(rsa|dsa|ecdsa|ed25519)(_sk)?(\.(bak|old|orig))?|\.netrc|\.npmrc|\.pypirc|\.pgpass|\.git-credentials|\.envrc|(.+)?\.env(\..+)?|known_hosts|credentials(\.json)?|auth\.json|service[-_]account.*\.json|client_secret.*\.json|cookies\.(txt|json|sqlite)|wg\d*\.conf)$/i;
const FILE_RULES: readonly { id: string; matches: (path: string) => boolean }[] = [
  {
    id: 'database-file',
    matches: (p) =>
      /\.(db|sqlite|sqlite3|db3)([-.](wal|shm|journal|backup|bak|old))?$|(dump|backup)[^/]*\.sql$/i.test(p),
  },
  { id: 'log-file', matches: (p) => /\.(log|xcresult)(\.[\d-]+|\.gz)?$/i.test(p) },
  {
    id: 'key-file',
    matches: (p) =>
      /\.(p8|p12|pfx|pem|key|ppk|asc|gpg|jks|keystore|kdbx|ovpn|keychain|keychain-db|mobileprovision|provisionprofile)$/i.test(
        p,
      ) ||
      (KEY_NAMES.test(basename(p)) && basename(p) !== '.env.example'),
  },
  // Mail, contacts, calendars and recorded traffic. A made-up one for a test is lifted by its path.
  { id: 'personal-file', matches: (p) => /\.(har|vcf|eml|mbox|ics)$|(^|\/)history\.jsonl$/i.test(p) },
];

export const fileHits = (path: string): string[] =>
  FILE_RULES.filter((r) => r.matches(path)).map((r) => r.id);

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ascii = (b: Buffer, from: number, to: number): string => b.toString('latin1', from, to);

/** The parts of a PNG that hold words or camera data. */
function pngHasText(b: Buffer): boolean {
  for (let at = 8; at + 8 <= b.length; at += 12 + b.readUInt32BE(at)) {
    if (['tEXt', 'zTXt', 'iTXt', 'eXIf'].includes(ascii(b, at + 4, at + 8))) return true;
  }
  return false;
}

/** Pictures and fonts of an app: how each begins, and whether it carries text beside the picture. */
const BINARY_FORMATS: Readonly<
  Record<string, { is: (b: Buffer) => boolean; hasText: (b: Buffer) => boolean }>
> = (() => {
  const starts =
    (...heads: string[]) =>
    (b: Buffer): boolean =>
      heads.some((h) => ascii(b, 0, h.length) === h);
  const never = (): boolean => false;
  const camera = (b: Buffer): boolean =>
    ['Exif\0', 'http://ns.adobe.com/', 'Photoshop 3.0', '<x:xmpmeta'].some((mark) =>
      b.includes(mark, 0, 'latin1'),
    );
  const jpeg = { is: starts('\xff\xd8\xff'), hasText: camera };
  return {
    '.png': { is: (b) => b.subarray(0, 8).equals(PNG), hasText: pngHasText },
    '.jpg': jpeg,
    '.jpeg': jpeg,
    '.gif': { is: starts('GIF8'), hasText: camera },
    '.webp': { is: starts('RIFF'), hasText: camera },
    '.icns': { is: starts('icns'), hasText: never },
    '.ico': { is: starts('\0\0\x01\0'), hasText: never },
    '.woff2': { is: starts('wOF2'), hasText: never },
    '.ttf': { is: starts('\0\x01\0\0', 'true'), hasText: never },
  };
})();

/** What is wrong with a file that is not plain text. One that is no known picture or font cannot be checked. */
export function binaryHit(path: string, content: Buffer): string | null {
  const format = BINARY_FORMATS[extname(path).toLowerCase()];
  if (format === undefined || !format.is(content)) return 'opaque-file';
  return format.hasText(content) ? 'picture-with-text' : null;
}
