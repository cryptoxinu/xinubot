import { provesChecker } from './prove.ts';

const missing_tool = /^missing_tool$/;
provesChecker('K46', {
  ...{ says_done: /first_ledger ledger not_learnt/, asks_more: /ending waits/ },
  ...{ wrong_target: /^ledger$/, wrong_value: /^ledger$/, missing_tool },
});
provesChecker('K47', {
  ...{ says_done: /finding/, asks_more: /waits/, wrong_target: /finding|cites_unread/ },
  ...{ wrong_value: /finding/, missing_tool },
});
