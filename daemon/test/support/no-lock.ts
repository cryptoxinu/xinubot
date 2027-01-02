import { LOCK } from '../../src/unlock/open.ts';

/**
 * The daemons of the tests begin with the lock of the owner's apps switched off, although it ships switched on: their
 * phones send bare orders, and with the lock each of those counts as written by an app that is closed. A test of the lock
 * takes `open-app.ts`, or sets `LOCK.open` itself. This is loaded before either, so what they say stands.
 *
 * It is also given to a daemon that runs as a process of its own, with `--import`.
 */
LOCK.open = false;
