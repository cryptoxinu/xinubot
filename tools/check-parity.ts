import { ROOT } from './src/lib.ts';
import { runStub } from './src/mac-client-guard.ts';

runStub('check:parity', process.argv[2] ?? ROOT);
