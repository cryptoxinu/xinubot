import { descriptorFaults } from './src/descriptors.ts';

const faults = await descriptorFaults();
for (const f of faults) console.error(f);
console.log(
  faults.length === 0 ? 'check:descriptors: clean' : `check:descriptors: ${faults.length} fault(s)`,
);
process.exit(faults.length === 0 ? 0 : 1);
