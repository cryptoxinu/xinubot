import assert from 'node:assert/strict';
import { test } from 'node:test';
import { areIn, valuesIn } from '../../src/wiki/values.ts';

const holds = (line: string, source: string): boolean => areIn(line, valuesIn(source));

test('line.checks: a value on a line stands whole in its source, in whatever form both write it', () => {
  const same: [string, string][] = [
    ['The price is 1,250 euros.', 'We agreed on €1250 for the lot.'],
    ['The price is 1250 EUR.', 'It is 1,250.00 € in all.'],
    ['Three crates arrive.', 'There are 3 crates.'],
    ['They meet on 4 March 2027.', 'See you 2027-03-04 then.'],
    ['They meet on 4 March.', 'See you on March 4, 2027.'],
    ['Delivery on Friday.', 'We deliver friday.'],
    ['Write to ann@harbor.example.', 'My address is Ann@Harbor.example.'],
    ['Twenty-five seats are booked.', 'I booked 25 seats.'],
    ['The deposit is 2 million dollars.', 'A deposit of $2m.'],
    ['Growth was 1.25%.', 'It grew by 1.25 percent.'],
    ['The call is at 9:30.', 'Call at 09:30.'],
    ['It ends in March 2027.', 'It ends on 2027-03-04.'],
    ['It may be late.', 'Nothing said about when.'],
    ['Their site is harbor.example.', 'See https://www.harbor.example/prices'],
  ];
  for (const [line, source] of same) assert.equal(holds(line, source), true, `${line} / ${source}`);

  const other: [string, string][] = [
    ['The price is 1,350 euros.', 'We agreed on €1250.'],
    ['The price is 125 euros.', 'It is 1.25 euros.'],
    ['The price is 25 euros.', 'It is 125 euros.'],
    ['It costs 40 euros.', 'It costs 40 dollars.'],
    ['It is -5 percent.', 'It is 5 percent.'],
    ['Four crates arrive.', 'There are 3 crates.'],
    ['They meet on 5 March.', 'See you on March 4, 2027.'],
    ['They meet on 4 March 2028.', 'See you on March 4, 2027.'],
    ['Delivery on Monday.', 'We deliver on Friday.'],
    ['Delivery in April.', 'We deliver in May.'],
    ['Write to bob@harbor.example.', 'My address is ann@harbor.example.'],
    ['Their site is harbour.example.', 'See harbor.example'],
    // Who is to say whether these are thousands, or which one is the month?
    ['It weighs 1.250 kilos.', 'It weighs 1.250 kilos.'],
    ['They meet on 03/04/2027.', 'We meet on 03/04/2027.'],
  ];
  for (const [line, source] of other) assert.equal(holds(line, source), false, `${line} / ${source}`);
});
