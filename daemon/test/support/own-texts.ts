/** What the owner has written themself to customers, by which the voice `work-partner` knows them. */
const OWN = [
  'The order is on its way now, and the driver calls you before noon.',
  'We start at nine, so please leave the side door open for us.',
  'The hall is free on Monday, and nobody else has asked for it so far.',
  'Your list came in today. We go through it and answer by the evening.',
  'The paint is dry by now, so the chairs can go back to their places.',
];
const FRONT =
  '---\nchannel: mail\naudience: customer\nsource: owner_written\ndate: 2026-10-01\nlanguage: en\n---\n';

/** Their files in `home/`. Five are as many as a voice needs before anything goes out in it without a tap. */
export const ownTexts = (many = OWN.length): Record<string, string> =>
  Object.fromEntries(
    OWN.slice(0, many).map((text, n) => [
      `owner/voices/work-partner/exemplars/mail-new/${n}.md`,
      `${FRONT}${text}\n`,
    ]),
  );
