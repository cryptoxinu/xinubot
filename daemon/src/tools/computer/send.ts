import type { VmElement, VmSight } from '@xinu/proto';
import { isGuarded } from '../../desk/hands.ts';
import type { Outside, Step } from './step.ts';

export interface MailHeaders {
  subject?: string;
  from?: string;
}

/** Same point measure as GuestDesk. Small unnamed images decorate the form. */
const CONTENT_SIDE = 64;
export const contentPicture = (e: VmElement): boolean =>
  e.role === 'image' && !e.label.trim() && Math.min(e.width, e.height) >= CONTENT_SIDE;

/** Only a complete form at this control can stand in for the owner's second look. */
function readable(seen: VmSight, form: VmSight, step: Step): boolean {
  return (
    step.isPress &&
    !!step.element?.label.trim() &&
    !form.cut &&
    form.number === seen.number &&
    form.window === seen.window &&
    form.app !== undefined &&
    !!form.app.id.trim() &&
    !isGuarded(form.app.id) &&
    !!form.app.name.trim() &&
    seen.app !== undefined &&
    form.app.id === seen.app.id &&
    form.app.name === seen.app.name &&
    !form.elements.some((e) => e.states.includes('secret'))
  );
}

/** A name supplied by the bot cannot substitute for the contents and destination seen in the window. */
export function readAction(seen: VmSight, form: VmSight, step: Step, details: Outside): boolean {
  if (details.kind === 'send' || !readable(seen, form, step) || form.regionDigest !== undefined) return false;
  const fields = form.elements.filter((e) => e.role !== 'button' && e.role !== 'menu item');
  const values = fields
    .flatMap((e) => [e.value, ...(e.states.includes('editable') ? [] : [e.label])])
    .filter(Boolean);
  const { kind, account, text, to = [], attachments = [] } = details;
  if (!values.length || (account !== undefined && !values.includes(account))) return false;
  if (![...to, ...attachments].every((v) => values.includes(v))) return false;
  if (kind === 'post' && !text?.trim()) return false;
  return text === undefined || fields.some((e) => e.states.includes('editable') && e.value === text);
}

// Each field counts once. An address in the message, a button label or a second, unaccounted-for
// recipient cannot stand in for a readable destination. The owner reader judges the meaning of the fields.
export function readSend(seen: VmSight, form: VmSight, step: Step, details: Outside): MailHeaders | null {
  const { kind, to = [], text, account, attachments = [] } = details;
  if (
    kind !== 'send' ||
    !readable(seen, form, step) ||
    !text?.trim() ||
    !to.length ||
    to.some((x) => !x.trim())
  )
    return null;

  // Use the names on the live controls, never a neighbouring static label. Reserve these
  // before matching values: a subject equal to the addressee or body cannot stand in for it.
  const headers: MailHeaders = {};
  const fields: VmElement[] = [];
  for (const e of form.elements) {
    if (e.role === 'button' || e.role === 'text') continue;
    if (e.role === 'image' && !e.label.trim() && !e.value && !contentPicture(e)) continue;
    const name = e.label.trim().replace(/:$/, '').trimEnd().toLowerCase();
    if (e.role === 'field' && name === 'subject') {
      if (headers.subject !== undefined) return null;
      headers.subject = e.value ?? '';
    } else if (name === 'from' && (e.role === 'pop-up' || e.role === 'field' || e.role === 'combo box')) {
      if (headers.from !== undefined || !e.value?.trim()) return null;
      headers.from = e.value;
    } else if ((e.role === 'field' || e.role === 'combo box') && (name === 'cc' || name === 'bcc')) {
      if (e.value || !e.states.includes('editable')) return null;
    } else {
      const empty = e.states.includes('editable') && !e.value;
      if (!empty || (e.role !== 'field' && e.role !== 'text area')) fields.push(e);
    }
  }
  if (account !== undefined && account !== headers.from) return null;
  const take = (value: string, roles: string[]): boolean => {
    const index = fields.findIndex((e) => {
      if (!roles.includes(e.role)) return false;
      if (e.role === 'field' || e.role === 'text area' || e.states.includes('editable'))
        return e.value === value;
      return (e.value ?? e.label) === value;
    });
    if (index < 0) return false;
    fields.splice(index, 1);
    return true;
  };
  if (!take(text, ['text area', 'field'])) return null;
  if (!to.every((who) => take(who, ['field', 'combo box', 'row', 'link']))) return null;
  if (!attachments.every((file) => take(file, ['row', 'link', 'image']))) return null;
  return fields.length === 0 ? headers : null;
}
