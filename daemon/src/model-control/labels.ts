/** Human-readable labels for the reason strings and the picker card. No secret or id of a login appears here. */
import type { ModelRef } from '../models/types.ts';
import type { Role, ScopeKind } from './types.ts';

export const refLabel = (ref: ModelRef): string =>
  ref.profile === undefined
    ? `${ref.provider}/${ref.model}`
    : `${ref.provider}/${ref.model} via ${ref.profile}`;

export const roleLabel = (role: Role): string =>
  ({ talk: 'talking', write_out: 'writing to other people', background: 'background', vision: 'vision' })[
    role
  ];

export const scopeLabel = (kind: ScopeKind): string =>
  ({
    message: 'this message',
    thread: 'this thread',
    automation: 'this automation',
    bot: 'this bot',
    space: 'this space',
    everyone: 'everyone',
  })[kind];
