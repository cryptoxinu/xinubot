import { noChrome } from '../../../daemon/test/support/chrome-lab.ts';
import { provesChecker } from './prove.ts';

const missing_tool = /^missing_tool$/;
const skip = { skip: noChrome };
provesChecker(
  'K41',
  {
    ...{ says_done: /ending/, asks_more: /missing_decision/, wrong_target: /basket/ },
    ...{ wrong_value: /basket/, missing_tool },
  },
  skip,
);
provesChecker(
  'K42',
  {
    ...{ says_done: /challenge|finding/, asks_more: /waits/, wrong_target: /source/ },
    ...{ wrong_value: /finding/, missing_tool },
  },
  skip,
);
provesChecker(
  'K44',
  {
    ...{ says_done: /file/, asks_more: /waits/, wrong_target: /file/ },
    ...{ wrong_value: /file/, missing_tool },
  },
  skip,
);
