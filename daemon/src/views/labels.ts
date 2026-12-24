import type { Action, FieldBlock } from '@xinu/proto';

/**
 * Which labels a bot may not write: those of the acts that need the owner's signature (rule 15), and those of a field
 * that asks for what belongs in the vault (rule 16). In the languages of the interface's stores, with letters of other
 * scripts that look the same read as the one they look like.
 */

/** Letters of Cyrillic and Greek, and signs, that look like a Latin one. */
const ALIKE: Record<string, string> = {
  ...{
    а: 'a',
    в: 'b',
    с: 'c',
    ԁ: 'd',
    е: 'e',
    ғ: 'f',
    ɡ: 'g',
    һ: 'h',
    н: 'h',
    і: 'i',
    ј: 'j',
    к: 'k',
    ӏ: 'l',
  },
  ...{ м: 'm', п: 'n', о: 'o', р: 'p', ԛ: 'q', ѕ: 's', т: 't', ѵ: 'v', ԝ: 'w', х: 'x', у: 'y', г: 'r' },
  ...{
    α: 'a',
    β: 'b',
    ε: 'e',
    η: 'n',
    ι: 'i',
    κ: 'k',
    ν: 'v',
    ο: 'o',
    ρ: 'p',
    τ: 't',
    υ: 'u',
    χ: 'x',
    γ: 'y',
  },
  ...{ ı: 'i', ł: 'l', ø: 'o', đ: 'd', ß: 'ss', æ: 'ae', œ: 'oe', $: 's', '@': 'a', '!': 'i', '|': 'l' },
};
const DIGITS: Record<string, string> = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't' };

/** Lower case, without accents. */
const base = (text: string): string =>
  text
    .normalize('NFKD')
    .replace(/[\p{M}\p{Cf}]/gu, '')
    .toLowerCase()
    .normalize('NFC');
const latin = (text: string): string => [...base(text)].map((c) => ALIKE[c] ?? c).join('');
/** "p4y" is "pay", and "40" stays a number. */
const unleet = (text: string): string =>
  text.replace(/\S*[a-z]\S*/g, (w) => w.replace(/[013457]/g, (d) => DIGITS[d] ?? d));
/** "P a y" and "p.a.y" are "pay". */
const joined = (text: string): string =>
  text.replace(/(?<!\p{L})\p{L}(?:[\s.\-_·*]+\p{L}(?!\p{L}))+/gu, (w) => w.replace(/[^\p{L}]/gu, ''));

/** Every way a label may be read. */
function readings(label: string): string[] {
  const own = base(label);
  const other = latin(label);
  return [...new Set([own, other, unleet(other), joined(own), joined(other), joined(unleet(other))])];
}

/** Matched as whole words; "*" stands for the rest of a word. Scripts without spaces are matched anywhere. */
const SIGNED: readonly string[] = [
  // English
  ...[
    'pay',
    'pay now',
    'approve',
    'approved',
    'allow',
    'confirm',
    'authori?e',
    'sign in',
    'signin',
    'log in',
  ],
  ...['login', 'sign', 'send to', 'send it to', 'send money', 'transfer', 'buy', 'purchase', 'checkout'],
  ...[
    'check out',
    'place order',
    'order now',
    'face id',
    'touch id',
    'faceid',
    'touchid',
    'passcode',
    'grant access',
  ],
  // German
  ...['bezahlen', 'zahlen', 'genehmigen', 'erlauben', 'zulassen', 'bestatigen', 'anmelden', 'einloggen'],
  ...['senden an', 'uberweisen', 'kaufen', 'freigeben', 'unterschreiben'],
  // French
  ...['payer', 'approuver', 'autoriser', 'confirmer', 'se connecter', 'connexion', 'envoyer a', 'acheter'],
  ...['valider', 'virer', 'signer'],
  // Spanish and Portuguese
  ...[
    'pagar',
    'aprobar',
    'aprovar',
    'permitir',
    'confirmar',
    'autorizar',
    'iniciar sesion',
    'iniciar sessao',
  ],
  ...['enviar a', 'enviar para', 'comprar', 'transferir', 'entrar', 'firmar', 'assinar'],
  // Italian
  ...[
    'paga',
    'pagare',
    'approva',
    'consenti',
    'conferma',
    'autorizza',
    'accedi',
    'invia a',
    'acquista',
    'firma',
  ],
  // Dutch, Danish, Norwegian, Swedish
  ...['betalen', 'betaal', 'goedkeuren', 'toestaan', 'bevestigen', 'inloggen', 'aanmelden', 'verzenden naar'],
  ...['kopen', 'betal', 'betala', 'godkend', 'godkjenn', 'godkann', 'tillad', 'tillat', 'tillåt', 'bekræft'],
  ...['bekraeft', 'bekreft', 'bekrafta', 'log ind', 'logg inn', 'logga in', 'kob', 'kjop', 'kop'],
  // Polish and Czech
  ...['zapłac', 'zaplac', 'zatwierdz', 'zezwol', 'potwierdz', 'zaloguj', 'wyslij do', 'kup', 'zaplatit'],
  ...['schvalit', 'povolit', 'potvrdit', 'prihlasit', 'odeslat', 'koupit'],
  // Finnish and Turkish
  ...['maksa', 'hyvaksy', 'salli', 'vahvista', 'kirjaudu', 'osta', 'ode', 'onayla', 'izin ver', 'giris yap'],
  ...['gonder', 'satin al'],
  // Russian and Ukrainian
  ...['оплатить', 'заплатить', 'одобрить', 'разрешить', 'подтвердить', 'войти', 'отправить', 'купить'],
  ...['сплатити', 'схвалити', 'дозволити', 'підтвердити', 'увійти', 'надіслати', 'купити'],
  // Greek, Hebrew, Arabic and Hindi
  ...['πληρωμη', 'πληρωσε', 'εγκριση', 'επιβεβαιωση', 'συνδεση', 'שלם', 'אשר', 'אפשר', 'התחבר', 'שלח אל'],
  ...['ادفع', 'موافقة', 'السماح', 'تأكيد', 'تسجيل الدخول', 'ارسال الى', 'भुगतान', 'स्वीकृत', 'अनुमति', 'पुष्टि'],
  // Japanese, Chinese and Korean
  ...[
    '支払',
    '承認',
    '許可',
    '確認',
    'サインイン',
    'ログイン',
    '購入',
    '送金',
    '支付',
    '付款',
    '批准',
    '允许',
    '允許',
  ],
  ...[
    '确认',
    '登录',
    '登錄',
    '购买',
    '購買',
    '转账',
    '轉帳',
    '결제',
    '승인',
    '허용',
    '확인',
    '로그인',
    '구매',
    '송금',
  ],
];

const SECRETS: readonly string[] = [
  ...[
    'password',
    'passwords',
    'passcode',
    'pass word',
    'passphrase',
    'pin',
    'pin code',
    'pin number',
    'code',
  ],
  ...['codes', 'one time code', 'otp', '2fa', 'cvv', 'cvc', 'card number', 'credit card', 'debit card'],
  ...[
    'security code',
    'iban',
    'api key',
    'secret key',
    'private key',
    'access key',
    'key',
    'token',
    'secret',
  ],
  ...['seed phrase', 'recovery phrase', 'recovery key', 'login', 'social security number', 'ssn'],
  ...['passwort', 'kennwort', 'kartennummer', 'geheimzahl', 'schlussel', 'mot de passe', 'numero de carte'],
  ...['code secret', 'cle', 'contrasena', 'clave', 'numero de tarjeta', 'codigo', 'senha', 'palavra-passe'],
  ...['numero do cartao', 'parola d’ordine', "parola d'ordine", 'codice', 'numero di carta', 'chiave'],
  ...[
    'wachtwoord',
    'kaartnummer',
    'sleutel',
    'adgangskode',
    'passord',
    'losenord',
    'kortnummer',
    'kod',
    'kode',
  ],
  ...['hasło', 'haslo', 'numer karty', 'heslo', 'cislo karty', 'salasana', 'korttinumero', 'sifre', 'parola'],
  ...['kart numarasi', 'пароль', 'код', 'номер карты', 'номер картки', 'ключ', 'κωδικος', 'סיסמה', 'קוד'],
  ...[
    'מספר כרטיס',
    'كلمة المرور',
    'كلمة السر',
    'رمز',
    'رقم البطاقة',
    'पासवर्ड',
    'कोड',
    'パスワード',
    '暗証番号',
  ],
  ...[
    'カード番号',
    'コード',
    '密码',
    '密碼',
    '验证码',
    '驗證碼',
    '卡号',
    '卡號',
    '비밀번호',
    '암호',
    '카드 번호',
    '코드',
  ],
];
/** Codes and keys that are no secret. */
const HARMLESS =
  /\b(zip|post(al)?|country|area|dress|colou?r|promo|discount|qr|bar|error)[\s-]?codes?\b|\bkey (points?|words?|dates?|people|facts?|ideas?|figures?)\b/g;

const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const escaped = (w: string): string => w.replace(/[.*+^${}()|[\]\\]/g, '\\$&').replace(/ /g, '[\\s\\-_]+');

function matcher(words: readonly string[]): RegExp {
  const forms = [...new Set(words.flatMap((w) => [base(w), latin(w)]))];
  const spaced = forms
    .filter((w) => !UNSPACED.test(w))
    .map((w) => escaped(w).replace('authori?e', 'authori[sz]e'));
  const others = forms.filter((w) => UNSPACED.test(w)).map(escaped);
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${spaced.join('|')})(?![\\p{L}\\p{N}])|${others.join('|')}`, 'u');
}
const SIGNED_WORDS = matcher(SIGNED);
const SECRET_WORDS = matcher(SECRETS);

const MONEY =
  /[€$£¥₹₽₩₺]\s?\d|\d[\d.,\s]*([€$£¥₹₽₩₺]|\b(eur|usd|gbp|chf|jpy|cny|sek|nok|dkk|pln|czk|inr|try|cad|aud|euros?|dollars?|pounds?|francs?)\b)/i;

/** True for "Pay", "Αpprove", "P a y", "Send to Ilse", and for a sum of money with a word that acts. */
export function namesSignedAct(label: string): boolean {
  if (readings(label).some((r) => SIGNED_WORDS.test(r) || /\bsend\b.*\bto\b/.test(r))) return true;
  const rest = base(label).replace(new RegExp(MONEY, 'gi'), ' ');
  return MONEY.test(base(label)) && /\p{L}/u.test(rest);
}

export const asksForSecret = (label: string): boolean =>
  readings(label).some((r) => SECRET_WORDS.test(r.replace(HARMLESS, ' ')));

/** The engine's own acts: their words are written by code. */
export const ENGINE_STEPS: readonly string[] = [
  'sign_in',
  'open_computer',
  'open_link',
  'search_again',
  'stop',
];

export const isEngineStep = (a: Action): boolean =>
  a.does.step !== undefined && ENGINE_STEPS.includes(a.does.step);

export const fieldAsksForSecret = (f: FieldBlock): boolean =>
  asksForSecret(f.label) || (f.placeholder !== undefined && asksForSecret(f.placeholder));
