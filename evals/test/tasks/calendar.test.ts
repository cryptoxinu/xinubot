import { provesChecker } from './prove.ts';

provesChecker('K23', {
  ...{ says_done: /same_time/, asks_more: /ending waits same_time/, wrong_target: /same_time other_event/ },
  ...{ wrong_value: /^same_time$/, missing_tool: /^missing_tool$/ },
});
