import { type NetworkInterfaceInfo, networkInterfaces } from 'node:os';

/** Such as a private network or a machine of our own brings. They keep their address while nothing outside is reached. */
const OF_THIS_MAC = /^(?:utun|bridge1\d\d|vmenet)/;

/** No address but those that a computer gives itself. */
export const hasNoNetwork = (
  faces: Readonly<Record<string, readonly NetworkInterfaceInfo[] | undefined>> = networkInterfaces(),
): boolean =>
  !Object.entries(faces)
    .flatMap(([name, list]) => (OF_THIS_MAC.test(name) ? [] : (list ?? [])))
    .some((x) => !x.internal && !/^(?:fe80:|169\.254\.)/i.test(x.address));
