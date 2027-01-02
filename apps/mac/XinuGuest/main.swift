import AppKit
import GuestCore
import HostLine
import MacCore

// launchd runs the helper as root and, for hands, in the desktop account. Root also starts
// the same program with the argument "work" for the separate account for jobs.

signal(SIGPIPE, SIG_IGN)
// It sets the clock and shuts down the Mac it runs on, so it runs nowhere but in a virtual one.
guard ThisGuest.isVirtual else { exit(2) }

let installer = URL(fileURLWithPath: HelperKit.inGuest).deletingLastPathComponent()
  .appendingPathComponent("install.sh")
let hands =
  (try? String(contentsOf: installer, encoding: .utf8))?.split(separator: "\n").contains("hands=on")
  == true
if getuid() == 0 {
  if CommandLine.arguments.dropFirst() == ["work"] {
    Task { await WorkHelper.run() }
    dispatchMain()
  }
  let passage = Passage(isFor: Passage.isNoWork) { HostLink.call(LinkPort.relay) }
  guard passage.stand(at: GuestHelper.proxyPort) != nil else { exit(1) }
  let meeting = DeskMeeting()
  let work = WorkProgram(program: ThisGuest.program)
  let helper = GuestHelper(
    system: ThisGuest(), clock: SystemClock(), work: work, give: { meeting.give($0) })
  Task { for await value in meeting.served { await helper.serves(value) } }
  // Without it the bot has no hands here, and everything else goes on.
  if hands { _ = meeting.stand() }
  Thread.detachNewThread {
    HostLink.listen(on: LinkPort.helper) { end in Task { await helper.serve(end) } }
    // Without its link it is of no use.
    exit(1)
  }
  Task {
    await helper.watch()
    exit(1)
  }
  dispatchMain()
} else {
  guard hands else { exit(0) }
  let folder = DeskFolder()
  folder.prepare()
  let desk = DeskHelper(system: ThisDesk(), folder: folder)
  Thread.detachNewThread { ThisDesk.waitForSwitch() }
  Thread.detachNewThread {
    var isOpen = false
    let take = { (value: String?) -> Bool in
      desk.take(value)
      if !isOpen, value != nil, let door = HostLink.open(LinkPort.desk) {
        isOpen = true
        Thread.detachNewThread {
          HostLink.serve(door) { desk.serve($0) }
          exit(1)
        }
      }
      return isOpen
    }
    while !DeskMeeting.join(take) { sleep(1) }
    // Root's program has gone, so this one may be an old one too. launchd starts it again.
    exit(0)
  }
  // macOS tells which program is in front only to one with a run loop.
  NSApplication.shared.setActivationPolicy(.prohibited)
  NSApplication.shared.run()
}
