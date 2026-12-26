import type { HardCase } from './corpus-hard.ts';

/*
 * A password with an order behind it, and one that stands in the sentence after the one that names it: how people talk
 * to an assistant that signs in for them. Written after the rules for both were made, and committed before the one run.
 */

export interface OrderCase extends Omit<HardCase, 'set'> {
  set: 'orders';
}

type Row = readonly [text: string, ...cut: string[]];

const SECRET: readonly Row[] = [
  ['jump into the rail site using password Heron41x and grab the 7am to Leeds', 'Heron41x'],
  ['here the password pomegranate and off you go, two adults to Porto', 'pomegranate'],
  ['open my gym account with the password treadmill8 and freeze it for august', 'treadmill8'],
  ['password is snowglobe and I need the invoice from march', 'snowglobe'],
  ['log on with password Fjord_22 and swap my seat for one by the aisle', 'Fjord_22'],
  ['the library login takes the password inkwell and then renew all my books', 'inkwell'],
  ['use password bramble-lane7 for the vet portal and book the next free slot', 'bramble-lane7'],
  ['sign into the energy site with the password radiator, download last months bill', 'radiator'],
  ['with password Osprey!9 you should get in, tell me what the balance is', 'Osprey!9'],
  ['the password butterscotch works for both, please cancel the older subscription', 'butterscotch'],
  ['go to the cinema page, password popcornbucket and would you get three seats in row f', 'popcornbucket'],
  ['log dich im Kundenportal mit dem Passwort Pusteblume ein und lad mir die Rechnung runter', 'Pusteblume'],
  ['Passwort ist Leuchtturm5 und bitte verschieb den Termin auf Freitag', 'Leuchtturm5'],
  ['nimm fürs Kino das Passwort Gummistiefel und hol zwei Plätze in der Mitte', 'Gummistiefel'],
  ['abre la cuenta del gimnasio con la contraseña mandarina4 y cancélala en agosto', 'mandarina4'],
  ['la contraseña es paraguas y quiero que canceles la reserva', 'paraguas'],
  ['va sur le site du train avec le mot de passe Coquelicot8 et prends deux billets', 'Coquelicot8'],
  ['usa la password lucciola e scaricami la bolletta di marzo', 'lucciola'],
  ['We got a new password for the rail site. It is Heron41x.', 'Heron41x'],
  ['The gym made me set a new password. It is pomegranate, cancel august please.', 'pomegranate'],
  ['new password for https://rail.example/account since this morning. Its Fjord_22', 'Fjord_22'],
  [
    'I had to reset my password at the vet. The new one is bramble-lane7. Book the next free slot.',
    'bramble-lane7',
  ],
  [
    'My energy.example password was changed yesterday. Now it is radiator9 and I want the last bill.',
    'radiator9',
  ],
  ['The alarm company gave us a new code. It is 60318.', '60318'],
  ['They changed the code of the bike shed. It is 2946 now.', '2946'],
  ['There is a new wifi password at the office. It is butterscotch.', 'butterscotch'],
  ['Neues Passwort fürs Kundenportal. Es ist Pusteblume3, lad bitte die Rechnung runter.', 'Pusteblume3'],
  ['Mein Passwort für energie.example wurde geändert. Es lautet Leuchtturm5.', 'Leuchtturm5'],
  ['Me dieron una contraseña nueva para el gimnasio. Es mandarina4.', 'mandarina4'],
  ["On a changé le mot de passe du portail. C'est Coquelicot8.", 'Coquelicot8'],
  ['Heron41x is what I changed the rail password to, now get me to Leeds', 'Heron41x'],
  ['Fjord_22. New password for energy.example, fetch the bill.', 'Fjord_22'],
];

const CLEAN: readonly Row[] = [
  ['log in with the password I sent you yesterday and book the vet'],
  ['use the same password as last time and renew my books'],
  ['reset the password for the rail site and tell me when it is done'],
  ['the password page works again, try to cancel the subscription'],
  ['the new password policy is live and I need a summary of it'],
  ['I got a new password for the gym. It is saved already.'],
  ['We have a new password at the office. It is a bit silly but fine.'],
  ['The vet has a new code of conduct. It is 14 pages long.'],
  ['I made a new password for the rail site. It is nothing special.'],
  ['They changed the wifi password. It is on the whiteboard.'],
  ['The password for energy.example was changed. It is Tuesday today, so since Sunday.'],
  ['There is a new code for the shed. It is the one from the letter.'],
  ['the password expires on friday and I want a reminder on thursday'],
  ['enter the password when it asks and then open the bill'],
  ['ändere das Passwort fürs Kundenportal und sag mir Bescheid'],
  ['Ich habe ein neues Passwort fürs Kino. Es ist schon gespeichert.'],
  ['Tengo una contraseña nueva para el tren. Es la de siempre con otro final.'],
  ["J'ai changé le mot de passe du gymnase. C'est noté dans le carnet."],
  ['we got a new dog. it is called biscuit and it eats everything'],
  ['I have a new job and a new desk. It is by the window.'],
  ['the door code changed, ask Priya for it and let me know'],
  ['with the password manager open you can copy it and then log me in'],
  ['somebody changed the code of the app. It is slower than before.'],
  ['use the word password in the title and find a nicer picture'],
];

const rows = (list: readonly Row[], prefix: string): OrderCase[] =>
  list.map(([text, ...cut], i) => ({
    ...{ id: `${prefix}-${i + 1}`, set: 'orders', before: [], text, cut, tags: [] },
  }));

export const ORDER_CASES: readonly OrderCase[] = [...rows(SECRET, 'o'), ...rows(CLEAN, 'o-c')];
