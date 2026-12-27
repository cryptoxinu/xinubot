/**
 * Whether this build has a way to a phone service. It has none, so no bot is offered a call and Permissions says nothing
 * of one (R-643, point 1). It becomes true together with the first adapter, after a lawyer's look and the owner's purchase.
 */
export const CALLS: { readonly open: boolean } = { open: false };
