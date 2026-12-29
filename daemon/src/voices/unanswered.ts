/** What the others have written since the owner last did, of messages in the order in which they came. */
export const unanswered = <M>(all: readonly M[], isOwn: (m: M) => boolean): M[] =>
  all.slice(all.findLastIndex(isOwn) + 1);
