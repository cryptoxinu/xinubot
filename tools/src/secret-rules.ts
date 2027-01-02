/**
 * Rules of our own beside those of the scanner: the services in the plan whose keys it does not know, and the two
 * usual ways a key reaches a log or a test, a bearer header and a password in an address. RE2 syntax.
 */
interface SecretRule {
  id: string;
  regex: string;
  /** The scanner looks at a text only when it holds one of these, in lower case. */
  keywords: string[];
  /** Below this the value is a word or a placeholder, not a key. */
  entropy?: number;
  /** Values that are harmless. */
  spared?: string;
}

const RULES: readonly SecretRule[] = [
  { id: 'claude-token', regex: String.raw`\bsk-ant-[a-z]{2,8}\d{2}-[\w-]{40,}`, keywords: ['sk-ant-'] },
  { id: 'openrouter-key', regex: String.raw`\bsk-or-v\d-[0-9a-f]{40,}`, keywords: ['sk-or-v'] },
  { id: 'xai-key', regex: String.raw`\bxai-[A-Za-z0-9]{40,}`, keywords: ['xai-'] },
  { id: 'groq-key', regex: String.raw`\bgsk_[A-Za-z0-9]{40,}`, keywords: ['gsk_'] },
  { id: 'cerebras-key', regex: String.raw`\bcsk-[a-z0-9]{40,}`, keywords: ['csk-'] },
  { id: 'fireworks-key', regex: String.raw`\bfw_[A-Za-z0-9]{22,}`, keywords: ['fw_'], entropy: 3.5 },
  { id: 'tavily-key', regex: String.raw`\btvly-[\w-]{24,}`, keywords: ['tvly-'], entropy: 3.5 },
  { id: 'brave-key', regex: String.raw`\bBSA[\w-]{27,30}\b`, keywords: ['bsa'], entropy: 3.8 },
  { id: 'tailscale-key', regex: String.raw`\btskey-[a-z]+-[\w-]{16,}`, keywords: ['tskey-'], entropy: 3 },
  {
    id: 'google-token',
    regex: String.raw`\b(?:ya29\.|1//0|GOCSPX-)[\w-]{24,}`,
    keywords: ['ya29.', '1//0', 'gocspx-'],
  },
  { id: 'google-key', regex: String.raw`\bAIza[\w-]{35}`, keywords: ['aiza'], entropy: 3 },
  // In an address the word "bot" stands right before the number.
  {
    id: 'telegram-token',
    regex: String.raw`(?:bot|\b)(\d{8,10}:[\w-]{35})(?:[^\w-]|$)`,
    keywords: [':'],
    entropy: 3.5,
  },
  {
    id: 'bearer-header',
    regex: String.raw`(?i)\bauthorization\b["']?\s*[:=,]\s*["'\x60]?(?:bearer|basic|token)\s+([\w.~+/-]{16,}=*)`,
    keywords: ['authorization'],
    entropy: 3,
  },
  {
    id: 'password-in-address',
    regex: String.raw`(?i)\b[a-z][a-z0-9+.-]*://[^\s/:@'"\x60<>]*:([^\s/@'"\x60<>{}$]{3,})@[^\s/]`,
    keywords: ['://'],
    spared: String.raw`(?i)^(?:pass|passwd|password|pw|secret|token|example|redacted|x+|\*+|\.+)$`,
  },
];

/**
 * The scanner's rule for any value named "key" takes `let key: P256.Signing.PrivateKey` for one. The whole value has to
 * be the name of a CryptoKit type.
 */
const SWIFT_KEY_TYPES = String.raw`^(?:SecureEnclave\.)?(?:P256|P384|P521|Curve25519)\.(?:Signing|KeyAgreement)\.(?:Private|Public)Key$`;

/**
 * An id of ours names a row and opens nothing. In a store it can stand right after a word such as "key", and then it is
 * chance whether its random letters look like one. With it the scanner may take the sign that closes a quoted name.
 */
const OWN_ID = String.raw`^[a-z]{2,3}_[0-9A-HJKMNP-TV-Z]{26}[>"']*$`;

/**
 * The scanner's rule for Sourcegraph takes any 40 hex digits for a key once its beginning, or the name of the service,
 * stands anywhere in the same file. So it is what a commit is called beside that name, and in a large file with random
 * letters by chance alone. Here the beginning stands right before the digits. It is the only rule of that shape: every
 * other one has some of its own signs in the value itself.
 */
const SOURCEGRAPH_KEY = String.raw`(?i)\b(sgp_(?:(?:[0-9a-f]{16}|local)_)?[0-9a-f]{40})\b`;

const quote = (s: string): string => `'''${s}'''`;

/** The configuration the scanner gets, so that none in a scanned tree or on this machine counts. */
export function scannerConfig(): string {
  const rules = RULES.map((r) =>
    [
      '[[rules]]',
      `id = ${quote(r.id)}`,
      `regex = ${quote(r.regex)}`,
      `keywords = [${r.keywords.map(quote).join(', ')}]`,
      ...(r.entropy === undefined ? [] : [`entropy = ${r.entropy}`]),
      ...(r.spared === undefined ? [] : ['[[rules.allowlists]]', `regexes = [${quote(r.spared)}]`]),
    ].join('\n'),
  );
  const spared = `[[rules]]\nid = 'generic-api-key'\n[[rules.allowlists]]\nregexes = [${[SWIFT_KEY_TYPES, OWN_ID].map(quote).join(', ')}]`;
  const nearer = `[[rules]]\nid = 'sourcegraph-access-token'\nregex = ${quote(SOURCEGRAPH_KEY)}`;
  return ['[extend]\nuseDefault = true', spared, nearer, ...rules].join('\n\n') + '\n';
}
