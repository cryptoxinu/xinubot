import { withFront } from '../bots/front-matter.ts';
import type { HomeFile, HomeRepo } from '../bots/home-repo.ts';
import type { ProposalApplier } from '../bots/proposals.ts';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import type { VoiceBook } from './book.ts';
import type { VoiceRule } from './learning.ts';
import { cardOf, cardPath, correctionsPath, exemplarFolder, shippedVoices } from './load.ts';
import type { AudienceChange } from './people.ts';
import { type PeopleParts, confirm, refreshAudience } from './people-rows.ts';
import { audiencesIn } from './resolve.ts';
import type { ExemplarChange, Offered } from './samples.ts';

export interface ApplierParts extends PeopleParts {
  home: () => HomeRepo;
  book: VoiceBook;
  /** After new exemplars: the habits of the card are measured again. */
  grown: (t: Tx, voice: string) => void;
}
const asItIs = (editedText: string | undefined): void => {
  if (editedText !== undefined)
    throw new XinuError('invalid_argument', 'this is taken as it is', { field: 'editedText' });
};
const fileOf = (e: Offered): string =>
  ['channel', 'audience', 'source', 'date', 'language'].reduceRight(
    (text, key) => withFront(text, [key], { ...e, source: 'owner_written' }[key as 'channel']),
    `${e.text}\n`,
  );

/** What takes effect when the owner says yes. Nothing of a voice changes on any other way (SEC-097, SEC-098). */
export function voiceAppliers(o: ApplierParts): ProposalApplier[] {
  const write = (t: Tx, files: HomeFile[], deviceId: string, proposalId: string): string =>
    o.home().commitIn(t, {
      ...{ verb: 'accept', files, origin: 'owner', proposalId },
      actor: { kind: 'owner', deviceId },
    }).commit;

  return [
    {
      kind: 'exemplar',
      apply(t, p, { deviceId, drop = [], editedText }) {
        asItIs(editedText);
        const { voice, items } = p.change as unknown as ExemplarChange;
        const taken = items.filter((i) => !drop.includes(i.id));
        if (taken.length === 0) return {};
        const files = taken.map((i) => ({
          path: `${exemplarFolder(voice)}/${i.task}/${i.date}-${i.id}.md`,
          text: fileOf(i),
        }));
        const commit = write(t, files, deviceId, p.id);
        o.grown(t, voice);
        return { commit };
      },
    },
    {
      kind: 'voice_rule',
      apply(t, p, { deviceId, editedText }) {
        asItIs(editedText);
        const { voice, features = {}, banned = [], corrections = [] } = p.change as unknown as VoiceRule;
        const view = o.home().view(t);
        const path = cardPath(voice);
        const card = view?.read(path) ?? shippedVoices().get(path);
        if (card === undefined) throw new XinuError('not_found', 'there is no such voice any more');
        const now = Object.entries(features).reduce(
          (text, [k, v]) => withFront(text, ['features', k], v),
          card,
        );
        const all = [...new Set([...cardOf(card).banned, ...banned])];
        const files: HomeFile[] = [];
        const text = banned.length === 0 ? now : withFront(now, ['banned'], all);
        if (text !== card) files.push({ path, text });
        if (corrections.length > 0) {
          const said = view?.read(correctionsPath(voice)) ?? '';
          const lines = corrections.map((c) => `- ${c}`).join('\n');
          files.push({
            path: correctionsPath(voice),
            text: `${said}${said === '' || said.endsWith('\n') ? '' : '\n'}${lines}\n`,
          });
        }
        return files.length === 0 ? {} : { commit: write(t, files, deviceId, p.id) };
      },
    },
    {
      kind: 'audience',
      refresh(t, p) {
        return refreshAudience(t, p, (space) => audiencesIn(o.book.voices(t), space));
      },
      apply(t, p, { editedText }) {
        const { audience, ...person } = p.change as unknown as AudienceChange;
        const said = editedText?.trim() ?? audience;
        if (said === undefined || !audiencesIn(o.book.voices(t), person.space).includes(said))
          throw new XinuError('invalid_argument', 'say who this is: one of the choices', {
            field: 'editedText',
          });
        confirm(t, o, { ...person, audience: said, proposalId: p.id });
        return {};
      },
    },
  ];
}
