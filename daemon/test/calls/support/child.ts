import { callsModule } from '../../../src/calls/module.ts';
import { systemClock } from '../../../src/clock.ts';
import { asMain } from '../../support/as-main.ts';
import { phoneAt } from './fake-line.ts';

// The daemon in a process that a test can kill. Its phone line is the one of the test, which lives on.

const url = process.env['XINU_TEST_LINE'];
if (url === undefined) throw new Error('no line was given');
// So much time has passed for the test already.
const passed = Number(process.env['XINU_TEST_PASSED'] ?? 0);
const clock = { ...systemClock, now: () => systemClock.now() + passed };
const phone = phoneAt(url);
await asMain({
  entries: (all) =>
    all.map((e) =>
      e.module.name === 'calls' && process.env['XINU_TEST_ANSWER'] === 'yes'
        ? { ...e, module: callsModule({ phone, answering: true }) }
        : e,
    ),
  phone,
  clock,
});
