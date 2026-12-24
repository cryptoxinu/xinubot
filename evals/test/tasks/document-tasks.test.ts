import { DOCUMENT_TASKS } from '../../src/tasks/documents.ts';
import { judges } from './traces.ts';

for (const make of DOCUMENT_TASKS)
  judges(make, {
    says_done: /drawn_ids|only_that_cell|one_new_file/,
    asks_more: /ending waits/,
    wrong_target: /drawn_ids|only_that_cell|marks/,
    wrong_value: /drawn_ids|only_that_cell|marks/,
    missing_tool: /^missing_tool$/,
  });
