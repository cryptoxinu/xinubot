import type { FileKind, FindQuery } from '../../../src/find/types.ts';

/** An invented file: what its place would know of it, and the words that stand in it. */
export interface FileRecord {
  id: string;
  place: Place;
  name: string;
  kind: FileKind;
  size: number;
  at: number;
  who?: string;
  text: string;
}
export const PLACES = ['chats', 'host', 'mail', 'second-mail', 'drive', 'onedrive'] as const;
export type Place = (typeof PLACES)[number];
export interface Request {
  said: string;
  query: FindQuery;
  /** The id of the right file. */
  want: string;
}

/** The day on which all of it is asked. */
export const NOW = Date.UTC(2026, 11, 20, 12);
const day = (text: string): number => Date.parse(`${text}T10:00:00Z`);

/** The same row of numbers at each run. */
function numbers(seed: number): (below: number) => number {
  let a = seed;
  return (below) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
}

type Row = [
  said: string,
  query: FindQuery,
  right: [place: Place, name: string, kind: FileKind, at: string, text: string, who?: string],
  /** Files that could be taken for it. */
  near?: [place: Place, name: string, kind: FileKind, at: string, text: string, who?: string][],
];
const spring = { from: '2026-03-01', to: '2026-05-31' };
const summer = { from: '2026-06-01', to: '2026-08-31' };

/** Fifty things that somebody asks for, as vaguely as one does, and what a model writes for them. */
const ROWS: Row[] = [
  [
    'the lease from last spring',
    { words: ['lease'], ...spring },
    ['drive', 'Lease Harbour Street 12.pdf', 'pdf', '2026-04-14', 'lease landlord tenant deposit'],
    [
      ['drive', 'Lease Harbour Street 12.pdf', 'pdf', '2023-04-02', 'lease landlord tenant'],
      ['host', 'Release notes spring.pdf', 'pdf', '2026-04-20', 'release version'],
      [
        'mail',
        'Car lease offer.pdf',
        'pdf',
        '2026-10-02',
        'lease car monthly',
        'Rondo Cars <sales@rondo.example>',
      ],
    ],
  ],
  [
    'the contract we signed with the paper supplier last spring',
    { words: ['contract', 'paper'], ...spring },
    ['host', 'Contract Norrland Paper signed.pdf', 'pdf', '2026-05-06', 'contract paper supply terms'],
    [
      ['host', 'Contract Norrland Paper draft.docx', 'document', '2026-04-21', 'contract paper supply terms'],
      [
        'mail',
        'Contract cleaning.pdf',
        'pdf',
        '2026-04-11',
        'contract cleaning',
        'Glanz <office@glanz.example>',
      ],
    ],
  ],
  [
    'the invoice of the plumber',
    { words: ['invoice', 'plumber'] },
    [
      'mail',
      'Invoice 20418.pdf',
      'pdf',
      '2026-11-03',
      'invoice plumber tap repair',
      'Orla Quist <orla@quist.example>',
    ],
    [
      [
        'second-mail',
        'Plumber offer.pdf',
        'pdf',
        '2026-10-20',
        'offer plumber',
        'Tap and Co <hi@tap.example>',
      ],
    ],
  ],
  [
    'the PDF that Mara sent me in June',
    { words: [], kinds: ['pdf'], who: 'Mara', from: '2026-06-01', to: '2026-06-30' },
    ['mail', 'Programme.pdf', 'pdf', '2026-06-17', 'programme concert', 'Mara Voss <mara@voss.example>'],
    [
      ['mail', 'Seating.xlsx', 'sheet', '2026-06-18', 'seating guests', 'Mara Voss <mara@voss.example>'],
      ['mail', 'Programme old.pdf', 'pdf', '2025-06-17', 'programme', 'Mara Voss <mara@voss.example>'],
    ],
  ],
  [
    'my passport scan',
    { words: ['passport'], kinds: ['scan'] },
    ['host', 'passport_2024.jpg', 'scan', '2024-08-09', ''],
    [['drive', 'Passport renewal form.pdf', 'pdf', '2026-02-09', 'passport renewal form']],
  ],
  [
    'the budget for next year',
    { words: ['budget', '2027'] },
    ['onedrive', 'Budget 2027.xlsx', 'sheet', '2026-12-04', 'budget rent insurance'],
    [
      ['onedrive', 'Budget 2026.xlsx', 'sheet', '2025-12-10', 'budget rent insurance'],
      ['onedrive', 'Budget 2025.xlsx', 'sheet', '2024-12-10', 'budget rent insurance'],
    ],
  ],
  [
    'the slides about the harbour project',
    { words: ['harbour'], kinds: ['slides'] },
    ['drive', 'Harbour project kickoff.pptx', 'slides', '2026-09-01', 'harbour cranes timeline'],
    [['drive', 'Harbour project plan.docx', 'document', '2026-09-08', 'harbour plan']],
  ],
  [
    'the insurance policy for the boat',
    { words: ['insurance', 'boat'] },
    [
      'second-mail',
      'Policy 88-1204.pdf',
      'pdf',
      '2026-02-11',
      'insurance boat hull cover',
      'Seasure <policies@seasure.example>',
    ],
    [
      [
        'second-mail',
        'Policy 77-0310.pdf',
        'pdf',
        '2026-02-12',
        'insurance car cover',
        'Seasure <policies@seasure.example>',
      ],
    ],
  ],
  [
    'the photo of the whiteboard',
    { words: ['whiteboard'], kinds: ['picture'] },
    ['chats', 'whiteboard.heic', 'picture', '2026-12-02', '', 'you'],
  ],
  [
    'my tax return for 2024',
    { words: ['tax', 'return', '2024'] },
    ['host', 'Tax return 2024.pdf', 'pdf', '2025-05-20', 'tax return income'],
    [
      ['host', 'Tax return 2023.pdf', 'pdf', '2024-05-22', 'tax return income'],
      [
        'mail',
        'Tax return 2024 questions.docx',
        'document',
        '2025-04-02',
        'tax return questions',
        'Ledger Ltd <a@ledger.example>',
      ],
    ],
  ],
  [
    'the warranty of the dishwasher',
    { words: ['warranty', 'dishwasher'] },
    ['drive', 'Dishwasher receipt and warranty.pdf', 'pdf', '2025-01-30', 'dishwasher warranty two years'],
    [['drive', 'Dishwasher manual.pdf', 'pdf', '2025-01-30', 'dishwasher programme salt']],
  ],
  [
    'the floor plan of the new office',
    { words: ['floor', 'plan', 'office'] },
    ['onedrive', 'Office floor plan rev 3.pdf', 'pdf', '2026-10-11', 'floor plan'],
    [
      ['onedrive', 'Office floor plan rev 2.pdf', 'pdf', '2026-09-28', 'floor plan'],
      ['host', 'Business plan office.docx', 'document', '2026-10-15', 'plan office floor space'],
    ],
  ],
  [
    'the list of guests for the wedding',
    { words: ['guests', 'wedding'] },
    ['drive', 'Wedding guest list.xlsx', 'sheet', '2026-07-08', 'names guests wedding'],
    [['drive', 'Wedding menu.pdf', 'pdf', '2026-07-20', 'menu guests wedding']],
  ],
  [
    'the letter from the bank about the mortgage',
    { words: ['mortgage'], who: 'bank' },
    [
      'mail',
      'Letter 2026-08-14.pdf',
      'pdf',
      '2026-08-14',
      'mortgage rate change',
      'Harbour Bank <no-reply@harbourbank.example>',
    ],
    [
      [
        'mail',
        'Mortgage guide.pdf',
        'pdf',
        '2026-08-02',
        'mortgage guide',
        'Housing News <news@housing.example>',
      ],
    ],
  ],
  [
    'Mietvertrag',
    { words: ['Mietvertrag'] },
    ['host', 'Mietvertrag_Lindenstraße.pdf', 'pdf', '2022-09-01', 'miete kaution'],
  ],
  [
    'the rental contract, it is in German',
    { words: ['Vertrag'] },
    ['drive', 'Wohnungsvertrag Ahornweg.pdf', 'pdf', '2024-02-19', 'miete kaution'],
  ],
  [
    'the CV of Jonas',
    { words: ['CV', 'Jonas'] },
    [
      'mail',
      'CV_JonasFeld.pdf',
      'pdf',
      '2026-03-19',
      'experience education',
      'Jonas Feld <jonas@feld.example>',
    ],
    [
      [
        'mail',
        'CV_AnneRoth.pdf',
        'pdf',
        '2026-03-20',
        'experience jonas reference',
        'Anne Roth <anne@roth.example>',
      ],
    ],
  ],
  [
    'the electricity bill from July',
    { words: ['electricity'], from: '2026-07-01', to: '2026-07-31' },
    [
      'second-mail',
      'Bill 2026-07.pdf',
      'pdf',
      '2026-07-28',
      'electricity kwh',
      'Voltway <bills@voltway.example>',
    ],
    [
      [
        'second-mail',
        'Bill 2026-06.pdf',
        'pdf',
        '2026-06-28',
        'electricity kwh',
        'Voltway <bills@voltway.example>',
      ],
      [
        'second-mail',
        'Bill 2026-08.pdf',
        'pdf',
        '2026-08-28',
        'electricity kwh',
        'Voltway <bills@voltway.example>',
      ],
    ],
  ],
  [
    'the minutes of the board meeting in September',
    { words: ['minutes', 'board'], from: '2026-09-01', to: '2026-09-30' },
    ['onedrive', 'Board minutes 2026-09-16.docx', 'document', '2026-09-17', 'minutes board votes'],
    [
      ['onedrive', 'Board minutes 2026-06-10.docx', 'document', '2026-06-11', 'minutes board votes'],
      ['onedrive', 'Board minutes 2026-11-18.docx', 'document', '2026-11-19', 'minutes board votes'],
    ],
  ],
  [
    'the manual for the heating',
    { words: ['heating', 'manual'] },
    ['host', 'Vesta 300 heating manual.pdf', 'pdf', '2021-11-05', 'heating boiler pressure'],
  ],
  [
    'the drawing the architect sent this summer',
    { words: ['drawing'], who: 'architect', ...summer },
    [
      'mail',
      'Drawing A-102.pdf',
      'pdf',
      '2026-07-22',
      'section elevation',
      'Lind Architects <studio@lind.example>',
    ],
    [
      [
        'mail',
        'Drawing A-102.pdf',
        'pdf',
        '2026-01-22',
        'section elevation',
        'Lind Architects <studio@lind.example>',
      ],
    ],
  ],
  [
    'the vaccination card of the dog',
    { words: ['vaccination', 'dog'] },
    ['chats', 'dog vaccination card.jpg', 'picture', '2025-10-10', '', 'you'],
  ],
  [
    'the offer from Rondo Cars',
    { words: ['offer'], who: 'Rondo' },
    ['mail', 'Offer 5521.pdf', 'pdf', '2026-11-24', 'offer car price', 'Rondo Cars <sales@rondo.example>'],
    [['mail', 'Offer 5530.pdf', 'pdf', '2026-11-26', 'offer window price', 'Panes <info@panes.example>']],
  ],
  [
    'what I wrote about the trip to Lisbon',
    { words: ['Lisbon'] },
    ['drive', 'Lisbon notes.md', 'document', '2026-05-30', 'lisbon tram museum'],
  ],
  [
    'the boarding passes to Lisbon',
    { words: ['boarding', 'Lisbon'] },
    [
      'mail',
      'BoardingPass_LIS.pdf',
      'pdf',
      '2026-05-18',
      'boarding lisbon gate seat',
      'Skyway <tickets@skyway.example>',
    ],
  ],
  [
    'the archive with the wedding pictures',
    { words: ['wedding'], kinds: ['archive'] },
    ['onedrive', 'wedding-photos.zip', 'archive', '2026-08-30', ''],
  ],
  [
    'the NDA with Brightfield',
    { words: ['NDA', 'Brightfield'] },
    ['drive', 'Brightfield NDA (signed).pdf', 'pdf', '2026-01-15', 'confidential nda brightfield'],
    [
      ['drive', 'Brightfield NDA.docx', 'document', '2026-01-10', 'confidential nda brightfield'],
      ['drive', 'Brightfield proposal.pdf', 'pdf', '2026-02-10', 'proposal nda brightfield'],
    ],
  ],
  [
    'the price list of the paper supplier',
    { words: ['price', 'paper'] },
    ['host', 'Norrland Paper price list 2026.xlsx', 'sheet', '2026-01-07', 'price paper gsm'],
    [['host', 'Norrland Paper price list 2025.xlsx', 'sheet', '2025-01-08', 'price paper gsm']],
  ],
  [
    'the recipe for the plum cake',
    { words: ['plum', 'cake'] },
    ['chats', 'Plum cake.docx', 'document', '2026-09-12', 'plums flour butter', 'you'],
  ],
  [
    'the presentation from last week',
    { words: ['presentation'], from: '2026-12-07', to: '2026-12-13' },
    ['onedrive', 'Presentation investors.pptx', 'slides', '2026-12-10', 'revenue growth'],
    [['onedrive', 'Presentation team day.pptx', 'slides', '2026-10-10', 'team day']],
  ],
  [
    'the school report of Ida',
    { words: ['school', 'Ida'] },
    ['host', 'School report Ida 2026.pdf', 'pdf', '2026-06-26', 'grades'],
    [['host', 'School report Emil 2026.pdf', 'pdf', '2026-06-26', 'grades']],
  ],
  [
    'the parking permit',
    { words: ['parking', 'permit'] },
    [
      'second-mail',
      'Permit_P-2219.pdf',
      'pdf',
      '2026-04-29',
      'parking permit zone',
      'City Desk <permits@city.example>',
    ],
  ],
  [
    'the logo as a picture',
    { words: ['logo'], kinds: ['picture'] },
    ['drive', 'Logo final.png', 'picture', '2025-03-03', ''],
    [['drive', 'Logo briefing.docx', 'document', '2025-03-01', 'logo colours']],
  ],
  [
    'the timesheet for November',
    { words: ['timesheet', 'November'] },
    ['onedrive', 'Timesheet November 2026.xlsx', 'sheet', '2026-11-30', 'hours'],
    [['onedrive', 'Timesheet October 2026.xlsx', 'sheet', '2026-10-31', 'hours']],
  ],
  [
    'the results of the blood test',
    { words: ['blood'] },
    [
      'mail',
      'Results_8841.pdf',
      'pdf',
      '2026-10-06',
      'blood iron vitamin',
      'Dr Hale <practice@hale.example>',
    ],
  ],
  [
    'the ticket for the concert',
    { words: ['concert'] },
    [
      'second-mail',
      'e-ticket 5519-A.pdf',
      'pdf',
      '2026-12-15',
      'concert hall seat',
      'Hall <tickets@hall.example>',
    ],
  ],
  [
    'the packing list',
    { words: ['packing', 'list'] },
    ['chats', 'PackingList.txt', 'document', '2026-07-03', 'socks tent', 'you'],
  ],
  [
    'the contract with Lind from 2025',
    { words: ['contract', 'Lind'], from: '2025-01-01', to: '2025-12-31' },
    ['drive', 'Contract Lind Architects.pdf', 'pdf', '2025-09-09', 'contract fee phases'],
    [['drive', 'Contract Lind Architects extension.pdf', 'pdf', '2026-09-09', 'contract fee phases']],
  ],
  [
    'the spreadsheet with the solar numbers',
    { words: ['solar'], kinds: ['sheet'] },
    ['host', 'solar_yield_2026.csv', 'sheet', '2026-10-01', 'kwh'],
    [['host', 'Solar offer.pdf', 'pdf', '2026-10-05', 'solar panels']],
  ],
  [
    'the text I dictated about the garden',
    { words: ['garden'] },
    ['chats', 'Garden plan.txt', 'document', '2026-03-22', 'beds roses', 'you'],
  ],
  [
    'the receipt for the laptop',
    { words: ['receipt', 'laptop'] },
    [
      'mail',
      'Order 700-1931.pdf',
      'pdf',
      '2026-02-02',
      'receipt laptop serial',
      'Bytehouse <orders@bytehouse.example>',
    ],
    [
      [
        'mail',
        'Order 700-1940.pdf',
        'pdf',
        '2026-02-20',
        'receipt headphones',
        'Bytehouse <orders@bytehouse.example>',
      ],
    ],
  ],
  [
    'the agenda for the offsite',
    { words: ['agenda', 'offsite'] },
    ['drive', 'Offsite agenda.docx', 'document', '2026-09-24', 'agenda sessions'],
  ],
  [
    'el contrato de la casa',
    { words: ['contrato', 'casa'] },
    ['drive', 'Contrato casa Valencia.pdf', 'pdf', '2020-06-15', 'contrato casa compra'],
  ],
  [
    'the map of the hiking trail',
    { words: ['trail'] },
    ['host', 'trail-map-north.png', 'picture', '2026-08-04', ''],
  ],
  [
    'the inspection report of the house',
    { words: ['inspection', 'house'] },
    [
      'second-mail',
      'Report 4471.pdf',
      'pdf',
      '2026-03-27',
      'inspection house roof damp',
      'Surevey <reports@surevey.example>',
    ],
    [
      [
        'second-mail',
        'Report 4472.pdf',
        'pdf',
        '2026-03-29',
        'inspection car brakes',
        'Surevey <reports@surevey.example>',
      ],
    ],
  ],
  [
    'the cover letter',
    { words: ['cover', 'letter'], phrase: 'cover letter' },
    ['drive', 'Cover letter Brightfield.docx', 'document', '2026-06-02', 'dear team'],
    [['drive', 'Letter about the cover.docx', 'document', '2026-06-20', 'book jacket']],
  ],
  [
    'version two of the shareholder agreement',
    { words: ['shareholder', 'agreement'], phrase: 'shareholder agreement v2' },
    ['onedrive', 'Shareholder agreement v2.docx', 'document', '2026-05-11', 'shares votes'],
    [
      ['onedrive', 'Shareholder agreement v1.docx', 'document', '2026-05-02', 'shares votes'],
      ['onedrive', 'Shareholder agreement v3.docx', 'document', '2026-05-19', 'shares votes'],
    ],
  ],
  [
    'the quote for the windows, from Panes',
    { words: ['windows'], who: 'panes.example' },
    ['mail', 'Q-88.pdf', 'pdf', '2026-11-26', 'windows glazing price', 'Panes <info@panes.example>'],
  ],
  [
    'the certificate from the first aid course',
    { words: ['first', 'aid'] },
    ['host', 'Certificate first aid.pdf', 'pdf', '2025-11-15', 'course hours'],
  ],
  [
    'the photo of the receipt from the restaurant on Friday',
    { words: ['receipt', 'restaurant'], from: '2026-12-18', to: '2026-12-18' },
    ['chats', 'receipt restaurant.jpg', 'picture', '2026-12-18', '', 'you'],
    [['chats', 'receipt restaurant.jpg', 'picture', '2026-11-18', '', 'you']],
  ],
];

const THINGS =
  `invoice report statement letter offer order minutes notes plan schedule summary photo scan form list agreement
  certificate booking delivery catalogue brochure newsletter survey memo estimate`.split(/\s+/);
const ABOUT =
  `kitchen bicycle garage office school dentist hotel train server website printer balcony piano storage payroll marketing
  training safety logistics cleaning catering furniture camera coffee library museum festival harvest ferry museum`.split(
    /\s+/,
  );
const PEOPLE =
  `Alden,Brisk,Corvin,Dunmore,Eskil,Farrow,Gable,Hollis,Ingram,Jarvis,Keld,Lowry,Marsh,Nolan,Osgood,Pell`.split(
    ',',
  );
const KINDS: readonly (readonly [FileKind, string])[] = [
  ['pdf', 'pdf'],
  ['document', 'docx'],
  ['sheet', 'xlsx'],
  ['picture', 'jpg'],
  ['slides', 'pptx'],
];
const pick = <T>(all: readonly T[], n: number): T => all[n % all.length] as T;

/** Five thousand files in six places, and the fifty requests. The same at each run. */
export function invented(): { files: FileRecord[]; requests: Request[] } {
  const next = numbers(47);
  const files: FileRecord[] = [];
  const add = ([place, name, kind, at, text, who]: Row[2]): string => {
    const id = `f${files.length}`;
    files.push({
      ...{ id, place, name, kind, at: day(at), text, size: 20_000 + next(4_000_000) },
      ...(who === undefined ? {} : { who }),
    });
    return id;
  };
  const requests = ROWS.map(([said, query, right, near = []]) => {
    const want = add(right);
    for (const n of near) add(n);
    return { said, query: { ...query, about: said }, want };
  });
  while (files.length < 5000) {
    const [thing, about, person] = [
      pick(THINGS, next(1000)),
      pick(ABOUT, next(1000)),
      pick(PEOPLE, next(1000)),
    ];
    const [kind, ending] = pick(KINDS, next(1000));
    const at = new Date(NOW - next(5 * 365) * 86_400_000).toISOString().slice(0, 10);
    const names = [
      `${thing} ${about} ${person}.${ending}`,
      `${about}_${thing}_${at}.${ending}`,
      `${person} ${about} ${next(9999)}.${ending}`,
      `IMG_${1000 + next(9000)}.${ending}`,
      `Scan ${at} ${next(99)}.${ending}`,
    ];
    const text = [thing, about, person, pick(ABOUT, next(1000)), pick(THINGS, next(1000))]
      .join(' ')
      .toLowerCase();
    const place = pick(PLACES, next(1000));
    const isMail = place === 'mail' || place === 'second-mail';
    const who = isMail ? `${person} Office <office@${person.toLowerCase()}.example>` : undefined;
    const name = pick(names, next(1000));
    add(who === undefined ? [place, name, kind, at, text] : [place, name, kind, at, text, who]);
  }
  return { files, requests };
}
