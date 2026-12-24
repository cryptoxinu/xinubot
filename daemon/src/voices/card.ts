import type { DraftCard, Json, SendTarget } from '@xinu/proto';
import { grantMaySend } from './grant-may-send.ts';
import type { Draft } from './types.ts';

/** What the owner sees of a draft. The words of a voice's rules stay here; only what was found in this text goes along. */
export function cardBody(d: Draft, text: string, choices: string[]): DraftCard {
  const { context: c, lint } = d;
  const noGrant = grantMaySend(d);
  // Who it is matters for as long as the owner has not said it and nothing else picks the voice.
  const open =
    d.threadAudience === null
      ? c.recipients.find((r) => r.knownBy !== 'confirmed' && r.pin === undefined)
      : undefined;
  // What the owner has written themself is not judged.
  const failures = c.untouched ? lint.failures : [];
  return {
    ...{ draftId: d.id, rev: d.rev, state: d.state, target: d.target as unknown as SendTarget, text },
    ...(d.actionId === null ? {} : { actionId: d.actionId }),
    recipients: c.recipients.map(({ handle, name }) => ({ handle, ...(name === undefined ? {} : { name }) })),
    ...(c.accountName === undefined ? {} : { accountName: c.accountName }),
    ...{
      withSignature: d.withSignature,
      language: d.language,
      flags: c.flags,
      notes: c.notes,
      claims: d.claims,
    },
    ...{ voice: d.voice, voiceVersion: d.voiceVersion, voiceReason: d.voiceReason },
    lint: {
      ...{ passed: failures.length === 0, firstPass: lint.firstPass, revised: lint.revised },
      ...{ thinVoice: lint.thinVoice, failures },
      ...(c.signature === undefined ? {} : { signature: c.signature }),
    } as unknown as Json,
    grantMaySend: noGrant === null,
    ...(noGrant === null ? {} : { noGrant }),
    ...(open === undefined || choices.length === 0
      ? {}
      : {
          audience: {
            ...{ handle: open.handle, choices },
            ...(open.entity === undefined ? {} : { entity: open.entity }),
            ...(open.name === undefined ? {} : { name: open.name }),
            ...(open.audience === undefined ? {} : { taken: open.audience }),
          },
        }),
    ...(c.samePerson === undefined ? {} : { samePerson: c.samePerson }),
    earlier: [],
  };
}
