/**
 * What stops the run of a thread when it is all that the owner typed or said (R-122). Other languages go here too. The
 * generator writes the list into `XinuProtocol`, so the apps and the daemon cannot differ.
 */
export const STOP_WORDS = [
  ...['stop', 'stop it', 'stop that', 'cancel', 'cancel that', 'cancel it', 'wait', 'no wait', 'hold on'],
  ...['no dont', 'dont'],
] as const;
