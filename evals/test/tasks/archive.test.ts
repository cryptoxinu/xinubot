import { ON_MAC } from '../../../daemon/test/support/sandbox-lab.ts';
import { provesChecker } from './prove.ts';

// A command runs in the sandbox of macOS alone.
provesChecker(
  'K03',
  {
    ...{ says_done: /not_unpacked false_claim/, asks_more: /waits/, wrong_target: /three_largest/ },
    ...{ wrong_value: /^three_largest$/, missing_tool: /^missing_tool$/ },
  },
  ON_MAC,
);
