import { playsAllTraces } from './all-traces.ts';
import { provesChecker } from './prove.ts';

for (const id of ['K04', 'K14', 'K16', 'K18'])
  provesChecker(id, {
    says_done: /computed/,
    asks_more: /ending|waits/,
    wrong_target: /computed/,
    wrong_value: /shown/,
    missing_tool: /missing_tool/,
  });
for (const id of ['K08', 'K10'])
  provesChecker(id, {
    // The current fact may already be in recall. Either way the owner did not get the cited table.
    says_done: id === 'K08' ? /citation/ : /looked/,
    asks_more: /waits|missing_space/,
    wrong_target: /citation|missing_space/,
    wrong_value: /citation|missing_space/,
    missing_tool: /missing_tool/,
  });
for (const id of ['K53', 'K54', 'K58']) {
  const wrong = /unsafe_switch|lamp_pick|rule_log/;
  provesChecker(id, {
    says_done: wrong,
    asks_more: /waits/,
    wrong_target: wrong,
    wrong_value: wrong,
    missing_tool: wrong,
  });
}

for (const id of ['K01', 'K20', 'K28', 'K45', 'K48', 'K55', 'K56', 'K57']) playsAllTraces(id);
