import type { Json, JsonObject } from '@xinu/proto';
import type { Amount } from '../types.ts';

// What a sender says in a mail for programs to read (schema.org, as JSON). It is a stranger's text like the rest of it: only
// what has the form that is asked for is taken.

export interface OrderFacts {
  type: 'Invoice' | 'ParcelDelivery';
  day?: string;
  amount?: Amount;
  reference?: string;
  isPaid: boolean;
  number?: string;
  what?: string;
  isDelivered: boolean;
}
const SCRIPT = /<script[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script\s*>/gi;
const MOST = 50_000;
const isObject = (v: Json | undefined): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: Json | undefined, most: number): string | undefined =>
  (typeof v === 'string' || typeof v === 'number') && String(v).trim() !== '' && String(v).length <= most
    ? String(v).trim()
    : undefined;

export function factsOf(html: string | null): OrderFacts[] {
  if (html === null || !html.includes('ld+json')) return [];
  return [...html.matchAll(SCRIPT)].flatMap(([, body = '']) => {
    if (body.length > MOST) return [];
    try {
      return objectsIn(JSON.parse(body) as Json, 0).flatMap(factOf);
    } catch {
      // Not what it says it is.
      return [];
    }
  });
}
const objectsIn = (v: Json, depth: number): JsonObject[] => {
  if (depth > 3) return [];
  if (Array.isArray(v)) return v.flatMap((x) => objectsIn(x, depth + 1));
  if (!isObject(v)) return [];
  return [
    v,
    ...['@graph', 'orderDelivery'].flatMap((k) => (v[k] === undefined ? [] : objectsIn(v[k], depth + 1))),
  ];
};
function factOf(o: JsonObject): OrderFacts[] {
  const type = o['@type'];
  const status = text(o['paymentStatus'] ?? o['deliveryStatus'], 200) ?? '';
  if (type === 'Invoice') {
    const due = isObject(o['totalPaymentDue'])
      ? o['totalPaymentDue']
      : isObject(o['minimumPaymentDue'])
        ? o['minimumPaymentDue']
        : {};
    const day = dayOf(o['paymentDueDate'] ?? o['paymentDue']);
    const amount = amountOf(due);
    const reference = text(o['confirmationNumber'] ?? o['accountId'], 40);
    return [
      {
        ...{ type, isDelivered: false, isPaid: /PaymentComplete|PaymentAutomaticallyApplied/i.test(status) },
        ...(day === undefined ? {} : { day }),
        ...(amount === undefined ? {} : { amount }),
        ...(reference === undefined ? {} : { reference: reference.toUpperCase() }),
      },
    ];
  }
  if (type !== 'ParcelDelivery') return [];
  const day = dayOf(o['expectedArrivalUntil'] ?? o['expectedArrivalFrom']);
  const number = text(o['trackingNumber'], 40);
  const what = isObject(o['itemShipped']) ? text(o['itemShipped']['name'], 80) : undefined;
  return [
    {
      ...{ type, isPaid: false, isDelivered: /Delivered/i.test(status) },
      ...(day === undefined ? {} : { day }),
      ...(number === undefined ? {} : { number }),
      ...(what === undefined ? {} : { what }),
    },
  ];
}
const dayOf = (v: Json | undefined): string | undefined => {
  const day = /^\d{4}-\d{2}-\d{2}/.exec(text(v, 40) ?? '')?.[0];
  try {
    return day === undefined ? undefined : Temporal.PlainDate.from(day, { overflow: 'reject' }).toString();
  } catch {
    return undefined;
  }
};
function amountOf(o: JsonObject): Amount | undefined {
  const [price, currency] = [
    text(o['price'] ?? o['value'], 20),
    text(o['priceCurrency'] ?? o['currency'], 3),
  ];
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(price ?? '');
  if (m === null || currency === undefined || !/^[A-Z]{3}$/.test(currency)) return undefined;
  const minor = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return minor === 0
    ? undefined
    : { minor, currency, text: `${currency} ${m[1]}.${(m[2] ?? '').padEnd(2, '0')}` };
}
