/** Signs that nobody sees and that a model reads: joiners, marks of direction and tags. */
const UNSEEN =
  /[\u00ad\u180e\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]|[\u{e0000}-\u{e0fff}]/gu;
export const visible = (s: string): string => s.replaceAll(UNSEEN, '');
