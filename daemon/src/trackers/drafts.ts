import type { Collection, Values } from './types.ts';

/** Whether rows wait in this tracker for the owner to approve them. Nothing but their hand says that one is approved. */
export const keepsDrafts = ({ schema }: Collection): boolean =>
  schema.owner_only.includes('status') &&
  (schema.fields.find((f) => f.name === 'status')?.options?.includes('approved') ?? false);
export const isApproved = (data: Values): boolean => data['status'] === 'approved';
