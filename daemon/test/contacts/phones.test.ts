import assert from 'node:assert/strict';
import { test } from 'node:test';
import { phoneIn, regionOf } from '../../src/connectors/contacts/phones.ts';

test('phones: the country of the owner is that of their time zone', () => {
  const zones: Record<string, string | null> = {
    ...{ 'Europe/Vienna': 'AT', 'Europe/Berlin': 'DE', 'America/New_York': 'US', 'Europe/London': 'GB' },
    ...{ 'Asia/Tokyo': 'JP', 'Australia/Sydney': 'AU', 'Europe/Rome': 'IT', UTC: null, 'Etc/GMT+3': null },
  };
  for (const [zone, region] of Object.entries(zones)) assert.equal(regionOf(zone), region, zone);
});

// `value` stands here without its plus.
const GIVEN: [raw: string, region: string | null, value: string | null][] = [
  ['0664 1234567', 'AT', '436641234567'],
  ['(0664) 123 45 67', 'AT', '436641234567'],
  [['+44 (0)', '7700 900123'].join(''), 'DE', '447700900123'],
  ['0043 664 1234567', 'US', '436641234567'],
  ['tel:+1-212-555-0101', null, '12125550101'],
  ['030/1234567', 'DE', '49301234567'],
  ['(212) 555-0101', 'US', '12125550101'],
  ['1-212-555-0101', 'US', '12125550101'],
  ['212.555.0101 ext. 12', 'CA', '12125550101'],
  ['011 43 664 1234567', 'US', '436641234567'],
  ['07700 900123', 'GB', '447700900123'],
  // There the 0 belongs to the number, and in Spain there is none.
  ['06 1234 5678', 'IT', '390612345678'],
  ['612 345 678', 'ES', '34612345678'],
  ['8 912 345-67-89', 'RU', '79123456789'],
  ['06 30 123 4567', 'HU', '36301234567'],
  // Nobody can dial these from elsewhere, or nobody knows where they are.
  ['112', 'AT', null],
  ['12345', 'AT', null],
  ['0664 1234567', null, null],
  ['555-0101', 'US', null],
  ['call me', 'AT', null],
  ['', 'AT', null],
];
test('phones: a number without a country is one of the owner’s own', () => {
  for (const [raw, region, value] of GIVEN)
    assert.equal(
      phoneIn(raw, region)?.value ?? null,
      value === null ? null : `+${value}`,
      `${raw} in ${String(region)}`,
    );
});
