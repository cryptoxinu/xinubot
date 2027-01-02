import type { Part } from '../part.ts';
import { alarms } from './alarms.ts';
import { automations } from './automations.ts';
import { bots } from './bots.ts';
import { calls } from './calls.ts';
import { choices } from './choices.ts';
import { composed } from './composed.ts';
import { connection } from './connection.ts';
import { drafts } from './drafts.ts';
import { earlier } from './earlier.ts';
import { errands } from './errands.ts';
import { savedExport } from './exports.ts';
import { fileJobs } from './file-jobs.ts';
import { files } from './files.ts';
import { followedOnline } from './followed-online.ts';
import { followed } from './followed.ts';
import { found } from './found.ts';
import { house } from './house.ts';
import { imports } from './imports.ts';
import { limits } from './limits.ts';
import { longWork } from './long-work.ts';
import { madePictures } from './made-pictures.ts';
import { mail } from './mail.ts';
import { meetings } from './meetings.ts';
import { memory, rivals } from './memory.ts';
import { onlineSheets } from './online-sheets.ts';
import { people } from './people.ts';
import { pictures } from './pictures.ts';
import { reminders } from './reminders.ts';
import { rules } from './rules.ts';
import { schedule } from './schedule.ts';
import { sends } from './sends.ts';
import { sheets } from './sheets.ts';
import { skills } from './skills.ts';
import { switches } from './switches.ts';
import { systems } from './systems.ts';
import { tasks } from './tasks.ts';
import { told } from './told.ts';
import { trackers } from './trackers.ts';
import { vault } from './vault.ts';
import { views } from './views.ts';
import { ways } from './ways.ts';
import { wiki } from './wiki.ts';

/** Each leaves something in the middle, so they are put last, and the backup is made before them. */
export const MIDDLE: readonly Part[] = [fileJobs, sends];
/** In the order in which they are put. A lane adds its part here with its feature. */
export const PARTS: readonly Part[] = [
  ...[
    bots,
    skills,
    rules,
    choices,
    memory,
    rivals,
    people,
    told,
    tasks,
    files,
    found,
    pictures,
    madePictures,
    sheets,
    onlineSheets,
    composed,
    views,
    vault,
    connection,
  ],
  ...[imports, earlier, house, trackers, followed, followedOnline, switches, drafts, automations],
  ...[
    reminders,
    alarms,
    limits,
    longWork,
    schedule,
    mail,
    errands,
    systems,
    calls,
    meetings,
    wiki,
    savedExport,
    ways,
  ],
  ...MIDDLE,
];
