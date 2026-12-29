import { DocFault } from './limits.ts';
import type { Asked } from './request.ts';

const AS_IT_WAS = 'Nothing was changed, and the file is as it was. It can still be read';
const ANEW = 'A new copy, saved by the program that it comes from, often works';
const UNREAD = `the file could not be read here. It may be damaged, or written in a way that is not known here. ${ANEW}`;

/** What is said when a program of ours ends for a reason that no rule foresaw: what did not happen, and what still can. */
export function gaveUp(asked: Asked): DocFault {
  return new DocFault('tool_failed', wordsFor(asked));
}
function wordsFor(asked: Asked): string {
  if ('ask' in asked) return UNREAD;
  const { work } = asked;
  if (work.is === 'texts' || work.is === 'places' || work.is === 'words') return UNREAD;
  // Both only work something out: what a service is told goes out later, when there is a plan for it.
  if (work.is === 'online')
    return 'this change could not be worked out here, and nothing was sent. A smaller one may work, and the sheet can still be read';
  if (work.is === 'beside' || work.is === 'laid') return 'nobody could look through this file here';
  if (work.is === 'returned') return 'nobody could compare this file with the one that was given out here';
  if (work.is === 'same') return 'nobody could compare the new file with the old one here';
  switch (work.change.op) {
    case 'make':
      return 'the new file could not be made, and nothing was written. A simpler one may work, such as one without its tables';
    case 'fill':
      return `the form could not be filled in here. ${AS_IT_WAS}, so say what belongs in each field, and the owner fills it in with a viewer`;
    case 'pages':
    case 'take':
      return `no new file could be made of these pages. ${AS_IT_WAS}, and other pages of it may work`;
    case 'pictures':
      return 'the pictures of this file could not be looked at one by one here';
    case 'words':
      return `the words could not be put behind the pages here. ${AS_IT_WAS}`;
    case 'cells':
    case 'text':
      return `the file could not be changed here. ${AS_IT_WAS}. ${ANEW}`;
  }
}
