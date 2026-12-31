/** A made-up home for FakeNetwork. Each interface gets its own /24 and the same host numbers. */
const subnet = (number: number) => (host: number) => [192, 168, number, host].join('.');
const wire = subnet(42);
const bridge = subnet(43);
const tunnel = (host: number) => [10, 42, 42, host].join('.');
const linkLocal = (a: number, b: number) => [169, 254, a, b].join('.');

export const HOME = {
  router: wire(1),
  nas: wire(2),
  mac: wire(3),
  spare: wire(4),
  other: wire(5),
  overlap: wire(6),
  bridge: bridge(1),
  guest: bridge(2),
  tunnel: tunnel(1),
  peer: tunnel(2),
  away: subnet(44)(2),
  routed: [172, 16, 42, 2].join('.'),
  metadata: linkLocal(169, 254),
  link: linkLocal(42, 2),
  linkV6: ['fe80', '', '42'].join(':'),
  uniqueV6: ['fd00', '', '42'].join(':'),
  shared: [100, 64, 42, 2].join('.'),
};
