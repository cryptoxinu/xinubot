/**
 * Whether bots can call through a real phone service. While it is off nobody is offered its connection or a voice, no bot
 * is offered a call, and Permissions says nothing of one (R-643, point 1). The owner has taken the legal risk on themselves
 * (R-697), so it waits for what only they can give: the account at the service, a number, and the sum of a month that they
 * sign. The first real calls go to their own telephone.
 */
export const CALLS: { readonly open: boolean; readonly answering: boolean } = {
  open: false,
  answering: false,
};
