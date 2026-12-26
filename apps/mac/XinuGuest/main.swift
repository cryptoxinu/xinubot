import Darwin
import Foundation
import GuestCore
import HelperCore
import MacCore

// xinu-guest: the one program of ours inside the bot's Mac (L60, rule 23). The guest's launchd starts it as root and starts
// it again when it ends. It takes no arguments, holds no key and opens one port, on the guest's own loopback.

signal(SIGPIPE, SIG_IGN)
// It sets the clock and shuts down the Mac it runs on, so it runs nowhere but in a virtual one.
guard ThisGuest.isVirtual, getuid() == 0 else { exit(2) }
let passage = Passage { HostLink.call(LinkPort.relay) }
guard passage.stand(at: GuestHelper.proxyPort) != nil else { exit(1) }
let helper = GuestHelper(system: ThisGuest(), clock: SystemClock())
Thread.detachNewThread {
  HostLink.listen(on: LinkPort.helper) { end in Task { await helper.serve(end) } }
  // Without its link it is of no use.
  exit(1)
}
await helper.watch()
