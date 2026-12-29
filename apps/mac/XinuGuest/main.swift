import Darwin
import Foundation
import GuestCore
import HostLine
import MacCore

// xinu-guest: the one program of ours inside the bot's Mac (L60, rule 23). The guest's launchd starts it as root and starts
// it again when it ends. It holds no key and opens one port, on the guest's own loopback. With the one argument `work` it is
// the helper of the account for the work of bots (L60c), which it starts itself.

signal(SIGPIPE, SIG_IGN)
// It sets the clock and shuts down the Mac it runs on, so it runs nowhere but in a virtual one.
guard ThisGuest.isVirtual, getuid() == 0 else { exit(2) }
if CommandLine.arguments.dropFirst() == ["work"] { await WorkHelper.run() }
let passage = Passage(isFor: Passage.isNoWork) { HostLink.call(LinkPort.relay) }
guard passage.stand(at: GuestHelper.proxyPort) != nil else { exit(1) }
let work = WorkProgram(program: ThisGuest.program)
let helper = GuestHelper(system: ThisGuest(), clock: SystemClock(), work: work)
Thread.detachNewThread { work.stand() }
Thread.detachNewThread {
  HostLink.listen(on: LinkPort.helper) { end in Task { await helper.serve(end) } }
  // Without its link it is of no use.
  exit(1)
}
await helper.watch()
