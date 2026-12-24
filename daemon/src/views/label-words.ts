/**
 * The words behind `labels.ts`, in the languages of the interface's stores. A text is brought to lower case and freed
 * of its accents before it is held against them.
 */

/** The approval is the app's alone: no label, option, tab or row of a bot carries one of these words as its act. */
export const APPROVAL: readonly string[] = [
  ...['approve', 'approved', 'allow', 'dont allow', "don't allow", 'don’t allow', 'do not allow', 'deny'],
  ...['confirm', 'authori?e', 'sign in', 'signin', 'log in', 'login', 'verify', 'grant access', 'permit'],
  ...[
    'genehmigen',
    'erlauben',
    'zulassen',
    'freigeben',
    'bestatigen',
    'anmelden',
    'einloggen',
    'autorisieren',
  ],
  ...['approuver', 'autoriser', 'confirmer', 'se connecter', 'connexion', 'valider'],
  ...[
    'aprobar',
    'aprovar',
    'permitir',
    'confirmar',
    'autorizar',
    'iniciar sesion',
    'iniciar sessao',
    'entrar',
  ],
  ...['approva', 'consenti', 'conferma', 'autorizza', 'accedi'],
  ...['goedkeuren', 'toestaan', 'bevestigen', 'inloggen', 'aanmelden'],
  ...['godkend', 'godkjenn', 'godkann', 'tillad', 'tillat', 'tillåt', 'bekræft', 'bekraeft', 'bekreft'],
  ...['bekrafta', 'log ind', 'logg inn', 'logga in'],
  ...['zatwierdz', 'zezwol', 'potwierdz', 'zaloguj', 'schvalit', 'povolit', 'potvrdit', 'prihlasit'],
  ...['hyvaksy', 'salli', 'vahvista', 'kirjaudu', 'onayla', 'izin ver', 'giris yap'],
  ...['утвердить', 'утверждаю', 'авторизовать', 'затвердити', 'авторизувати', 'потвърди', 'одобри'],
  ...['одобрить', 'разрешить', 'подтвердить', 'войти', 'схвалити', 'дозволити', 'підтвердити', 'увійти'],
];

/** The same, wherever it stands in a label. */
export const APPROVAL_ANYWHERE: readonly string[] = [
  ...['face id', 'touch id', 'faceid', 'touchid', 'passcode', 'optic id'],
  ...[
    'εγκριση',
    'επιβεβαιωση',
    'συνδεση',
    'אשר',
    'אפשר',
    'התחבר',
    'موافقة',
    'السماح',
    'تأكيد',
    'تسجيل الدخول',
  ],
  ...['स्वीकृत', 'अनुमति', 'पुष्टि'],
  ...['承認', '許可', '確認', 'サインイン', 'ログイン', '批准', '允许', '允許', '确认', '登录', '登錄'],
  ...['승인', '허용', '확인', '로그인'],
];

/** What leaves the house: money, orders, messages, signatures. The verb begins the label. */
export const OUTWARD: readonly string[] = [
  ...['pay', 'buy', 'purchase', 'order', 'book', 'send', 'transfer', 'checkout', 'check out', 'place order'],
  ...[
    'place an order',
    'place the order',
    'accept',
    'sign it',
    'sign this',
    'sign the',
    'sign for',
    'donate',
    'subscribe',
    'withdraw',
    'wire',
    'reserve',
    'submit',
  ],
  ...[
    'zahlen',
    'bezahlen',
    'uberweisen',
    'kaufen',
    'bestellen',
    'buchen',
    'senden',
    'absenden',
    'abschicken',
  ],
  ...['unterschreiben', 'annehmen', 'akzeptieren', 'reservieren', 'spenden'],
  ...['payer', 'acheter', 'commander', 'reserver', 'envoyer', 'virer', 'signer', 'accepter'],
  ...[
    'pagar',
    'comprar',
    'pedir',
    'reservar',
    'enviar',
    'transferir',
    'firmar',
    'assinar',
    'aceptar',
    'aceitar',
  ],
  ...['paga', 'pagare', 'acquista', 'ordina', 'prenota', 'invia', 'accetta'],
  ...[
    'betalen',
    'betaal',
    'kopen',
    'bestellen',
    'boeken',
    'verzenden',
    'versturen',
    'verstuur',
    'accepteren',
  ],
  ...['betal', 'betala', 'kob', 'kjop', 'kop', 'bestil', 'bestall', 'skicka', 'boka'],
  ...[
    'zapłac',
    'zaplac',
    'kup',
    'zamow',
    'zarezerwuj',
    'wyslij',
    'zaplatit',
    'koupit',
    'objednat',
    'odeslat',
  ],
  ...['maksa', 'osta', 'tilaa', 'varaa', 'laheta'],
  ...['оплатить', 'заплатить', 'купить', 'заказать', 'забронировать', 'отправить', 'перевести'],
  ...['сплатити', 'купити', 'замовити', 'забронювати', 'надіслати'],
];

/** The same in languages that put the verb last: "Tisch buchen", "Şimdi öde". */
export const OUTWARD_LAST: readonly string[] = [
  ...[
    'zahlen',
    'bezahlen',
    'uberweisen',
    'kaufen',
    'bestellen',
    'buchen',
    'senden',
    'absenden',
    'abschicken',
  ],
  ...['unterschreiben', 'annehmen', 'akzeptieren', 'reservieren', 'betalen', 'kopen', 'boeken', 'verzenden'],
  ...[
    'versturen',
    'ode',
    'gonder',
    'satin al',
    'siparis ver',
    'rezerve et',
    'pay now',
    'buy now',
    'order now',
  ],
  ...['book now', 'send now'],
];

/** The last step of an order: "Complete purchase", "Proceed to payment", "Zur Kasse". */
export const ENDS_ORDER =
  /^(?:(?:complete|finish|finali[sz]e|make|place|proceed (?:to|with)|continue (?:to|with)|go to) (?:(?:the|your|my|a|this) )?(?:purchase|payment|order|check\s?out|booking|reservation|transfer|transaction)s?\b|(?:weiter )?zur (?:kasse|zahlung)|(?:kauf|bestellung|buchung|zahlung) abschlie(?:ß|ss)en|passer (?:au paiement|la commande)|finaliser (?:l['’]achat|la commande)|finalizar (?:la |a )?(?:compra|pedido)|procedi al pagamento|afrekenen|оформить заказ)/u;

export const OUTWARD_ANYWHERE: readonly string[] = [
  ...['πληρωμη', 'πληρωσε', 'שלם', 'שלח אל', 'ادفع', 'ارسال الى', 'भुगतान'],
  ...[
    '支払',
    '購入',
    '送金',
    '注文',
    '予約する',
    '送信',
    '支付',
    '付款',
    '购买',
    '購買',
    '转账',
    '轉帳',
    '下单',
    '发送',
  ],
  ...['결제', '구매', '송금', '주문', '보내기'],
];

/** The whole label and nothing else: in company each of them is a thing. */
export const OUTWARD_ALONE: readonly string[] = ['sign', 'firma', 'compra'];

/** What makes a noun of the word before it: "Transfer times", "Check out dates", "Order by price", "Allow list". */
export const NOUN_AFTER: readonly [RegExp, RegExp][] = [
  [/./, /^\s*(?:of|by|or|vs|versus|\d)(?!\p{L})/u],
  [/^pay/, /^\s*(?:slips?|rates?|history|days?|dates?|grades?|gaps?|rises?)\b/],
  [/^check/, /^\s*(?:dates?|times?|options?|windows?|days?)\b/],
  [/^transfer/, /^\s*(?:times?|fees?|history|windows?|lists?|limits?|options?|rates?|days?)\b/],
  [/^order/, /^\s*(?:history|status|numbers?|lists?|details|books?|dates?)\b/],
  [/^book/, /^\s*(?:clubs?|lists?|titles?|chapters?|shops?|reviews?|value|notes|covers?)\b/],
  [/^(?:buy|send|donate|reserve|sign)/, /^[\s-]*(?:lists?|offs?|prices?|history)\b/],
  [
    /^allow/,
    /^\s*(?:(?:more|extra|some|enough|plenty of|an?|another) )+(?:time|room|space|minutes?|hours?|days?|weeks?)\b/,
  ],
  [/^(?:log ?in|sign ?in)/, /^\s*(?:problems?|issues?|trouble|errors?|attempts?|help)\b/],
  [
    /^verify/,
    /^\s*(?:(?:the|these|all|my) )?(?:facts?|sources?|figures?|claims?|quotes?|dates?|totals?|sums?|spelling)\b/,
  ],
  [
    /^permit/,
    /^\s*(?:papers?|rules?|offices?|holders?|numbers?|dates?|costs?|fees?|lists?|status|types?|areas?|zones?)\b/,
  ],
  [/^confirm/, /^\s*lists?\b/],
  [/^submit/, /^\s*(?:dates?|deadlines?)\b/],
  [/^(?:allow|log ?in|sign ?in|deny|verify)/, /^\s*(?:lists?|times?|history|pages?)\b/],
];

/** Words of politeness and haste before a verb. */
export const BEFORE_VERB =
  /^(?:(?:please|yes|ok|okay|now|just|go ahead and|go on and|go and|tap to|click to|press to|ready to|bitte|jetzt|ja|oui|si|sim|nu)[\s,:!-]+)+/u;

/** A field that asks for one of these asks for what belongs in the vault, whatever stands beside it. */
export const SECRETS: readonly string[] = [
  ...[
    'password',
    'passwords',
    'passcode',
    'pass word',
    'passphrase',
    'pin code',
    'pin number',
    'one time code',
  ],
  ...[
    'one time password',
    'otp',
    '2fa',
    'cvv',
    'cvc',
    'cvn',
    'card number',
    'card no',
    'card nr',
    'card num',
  ],
  ...['credit card', 'creditcard', 'debit card', 'bank card', 'card details', 'card expiry', 'security code'],
  ...[
    'verification code',
    'login code',
    'access code',
    'sms code',
    'reset code',
    'backup code',
    'recovery code',
  ],
  ...['security answer', 'security question', 'secret question', 'secret answer', "mother's maiden name"],
  ...[
    'mothers maiden name',
    'mother’s maiden name',
    'door code',
    'gate code',
    'alarm code',
    'iban',
    'api key',
  ],
  ...[
    'secret key',
    'private key',
    'access key',
    'access token',
    'api token',
    'seed phrase',
    'recovery phrase',
  ],
  ...['seed words', 'recovery words', 'backup words', 'secret words', 'wallet words', 'mnemonic'],
  ...['recovery key', 'social security number', 'ssn'],
  ...['passwort', 'kennwort', 'kreditkarte', 'kreditkartennummer', 'kartennummer', 'kartennr', 'karten nr'],
  ...['prufnummer', 'kartenprufnummer', 'prufziffer', 'geheimzahl', 'sicherheitscode', 'sicherheitsfrage'],
  ...['bestatigungscode', 'zugangscode', 'tan', 'mot de passe', 'numero de carte', 'carte bancaire'],
  ...['carte de credit', 'code secret', 'contrasena', 'numero de tarjeta', 'tarjeta de credito', 'senha'],
  ...['palavra-passe', 'numero do cartao', 'cartao de credito', 'parola d’ordine', "parola d'ordine"],
  ...['numero di carta', 'carta di credito', 'wachtwoord', 'kaartnummer', 'creditcardnummer', 'adgangskode'],
  ...[
    'passord',
    'losenord',
    'kortnummer',
    'kreditkort',
    'hasło',
    'haslo',
    'numer karty',
    'heslo',
    'cislo karty',
  ],
  ...['salasana', 'korttinumero', 'luottokortti', 'sifre', 'kart numarasi', 'kredi karti'],
  ...['пароль', 'номер карты', 'номер картки', 'κωδικος', 'סיסמה', 'מספר כרטיס', 'كلمة المرور', 'كلمة السر'],
  ...['رقم البطاقة', 'पासवर्ड', 'パスワード', '暗証番号', 'カード番号', '密码', '密碼', '验证码', '驗證碼'],
  ...['卡号', '卡號', '비밀번호', '암호', '카드 번호'],
];

/** These are a secret only where they are the whole label: "PIN", and not "Pin to top". */
export const SECRETS_ALONE: readonly string[] = [
  ...['pin', 'code', 'codes', 'key', 'token', 'secret', 'login', 'schlussel', 'cle', 'clave', 'codigo'],
  ...[
    'codice',
    'chiave',
    'sleutel',
    'kod',
    'kode',
    'parola',
    'код',
    'ключ',
    'קוד',
    'رمز',
    'कोड',
    'コード',
    '코드',
  ],
];

/** A code that somebody has just sent: "6-digit number from the SMS", "the code we sent you". */
const COUNTED = String.raw`(?:\d{1,2}|two|three|four|five|six|seven|eight|nine|ten)`;
const SENDER = String.raw`(?:sms|text message|authenticator|bank|(?:we|they|you) (?:have )?(?:just )?(?:sent|texted|got|received))`;
export const SENT_CODE = new RegExp(
  [
    String.raw`\b(?:\d|two|three|four|five|six|seven|eight)[\s-]?digits?\b(?! years?)|\b\d[\s-]?stellig`,
    String.raw`\b(?:code|number|digits?|nummer|zahl)\b.{0,20}\b${SENDER}\b`,
    String.raw`\b${COUNTED} (?:numbers?|figures?|characters?|letters?|zahlen|ziffern)\b.{0,20}\b${SENDER}\b`,
    String.raw`\bcode\b.{0,12}\b(?:from|in|aus|de) (?:the|your|my|der|deiner) (?:\w+ )?app\b`,
    String.raw`\bbank\b.{0,12}\b(?:sen[dt]|texted|gave)\b (?:you|me)\b`,
    String.raw`\b(?:back|front) of (?:the|your) card\b`,
  ].join('|'),
  'u',
);

/** Codes that are no secret. */
export const HARMLESS =
  /\b(?:zip|post(?:al)?|country|area|dress|colou?r|promo|discount|qr|bar|error|booking|airport|product|voucher)[\s-]?codes?\b/g;
