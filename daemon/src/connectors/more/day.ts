import { XinuError } from '../../errors.ts';
import { absolute, dayIn } from '../../memory/dates.ts';

/** Turn relative days into the actual date before the action is judged. */
export function datesOf(
  service: string,
  values: Record<string, string>,
  at: number,
  zone: string,
): Record<string, string> {
  if (service !== 'things' && service !== 'trello') return values;
  const a = { ...values };
  for (const field of service === 'things' ? ['when', 'deadline'] : ['due']) {
    const value = a[field];
    if (!value) continue;
    if (field === 'when' && ['anytime', 'someday'].includes(value)) continue;
    if (field === 'due' && value === 'none') continue;
    const day = absolute(value, dayIn(at, zone));
    try {
      if (field === 'due' && day.includes('T')) a[field] = Temporal.Instant.from(day).toString();
      else {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new RangeError();
        const date = Temporal.PlainDate.from(day);
        a[field] =
          field === 'due'
            ? date.toZonedDateTime({ timeZone: zone, plainTime: '17:00' }).toInstant().toString()
            : date.toString();
      }
    } catch {
      throw new XinuError(
        'invalid_argument',
        'Choose a calendar day or give a date and time with its time zone.',
      );
    }
  }
  return a;
}
