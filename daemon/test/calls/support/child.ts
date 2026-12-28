import { systemClock } from '../../../src/clock.ts';
import { asMain } from '../../support/as-main.ts';
import { phoneAt } from './fake-line.ts';

// The daemon in a process that a test can kill. Its phone line is the one of the test, which lives on.

const url = process.env['XINU_TEST_LINE'];
if (url === undefined) throw new Error('no line was given');
// So much time has passed for the test already.
const passed = Number(process.env['XINU_TEST_PASSED'] ?? 0);
const clock = { ...systemClock, now: () => systemClock.now() + passed };
await asMain({ entries: (all) => all, phone: phoneAt(url), clock });
