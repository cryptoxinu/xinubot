/**
 * Whether bots can call through a real phone service. While it is off nobody is offered its connection or a voice, no
 * bot is offered a call, and Permissions says nothing of one (R-643, point 1). The owner has taken the legal risk on
 * themselves (R-697). On since 2027-01-01 by the owner's decision. No call goes out before they have given what only
 * they can: the account at the service, a number, and the sum of a month that they sign. The first real calls go to
 * their own telephone.
 */
export const CALLS: { readonly open: boolean; readonly answering: boolean } = {
  open: true,
  answering: true,
};
