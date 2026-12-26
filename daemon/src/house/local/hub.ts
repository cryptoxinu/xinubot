/**
 * The loopback form of a multicast group. The simulated house runs a small relay on 127.0.0.1: who sends it `JOIN` hears
 * from then on what any member sends. So the real protocols run between processes and not one packet is multicast.
 */
export const JOIN = Buffer.from('xinu-house join');
export const LEAVE = Buffer.from('xinu-house leave');

/** What the relay puts before a datagram: who sent it, as `family address port` and a line feed. */
export function withSender(data: Uint8Array, address: string, port: number): Buffer {
  return Buffer.concat([Buffer.from(`${address} ${port}\n`), data]);
}
export function senderOf(data: Uint8Array): { address: string; port: number; data: Uint8Array } | null {
  const end = data.indexOf(10);
  if (end < 0 || end > 60) return null;
  const [address = '', port = ''] = Buffer.from(data.subarray(0, end)).toString('utf8').split(' ');
  return address === '' || !/^\d+$/.test(port)
    ? null
    : { address, port: Number(port), data: data.subarray(end + 1) };
}
