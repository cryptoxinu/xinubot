import { parentPort } from 'node:worker_threads';
import { type Order, carryOut } from './work.ts';

/** The thread of `WorkerLink`: one order after another, each with its answer. */
parentPort?.on('message', (order: Order) => {
  void carryOut(order).then((outcome) => parentPort?.postMessage(outcome));
});
