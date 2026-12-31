import AppKit
import HostLine
import MacCore
import OwnMac

// xinu-vm: runs the one macOS guest of a bot, or makes it (L60a). Xinu Host starts it and speaks with it on descriptor 3; it
// takes no arguments and no credential any other way. It ends with its guest, and the guest ends with it.

umask(0o077)
signal(SIGPIPE, SIG_IGN)
guard CommandLine.arguments.count == 1, fcntl(3, F_GETFD) >= 0 else { exit(2) }
let host = LineChannel(descriptor: 3)
let clock = SystemClock()
// A stalled framework transition on the main actor must not postpone the parent's deadline.
Task.detached {
  do {
    try await GuestRun.waitForParentLoss(clock: clock) { host.ended != nil }
  } catch {
    // Without the clock the guest could outlive its host indefinitely.
    _exit(2)
  }
  _exit(1)
}
let report: @MainActor (Report) -> Void = { report in
  if let line = try? JSONEncoder().encode(report) { host.send(line) }
}
// What was said last goes out before the end.
let leave: @MainActor () -> Void = { host.closeAfterWrites(.exit) }
let run = GuestRun(
  .init(
    make: { set, kit, size, ended in
      try FrameworkMachine(set: set, helper: kit, size: size, ended: ended)
    }, clock: clock, report: report, leave: leave,
    log: { try? FileHandle.standardError.write(contentsOf: Data("\($0)\n".utf8)) }))
let maker = GuestMaker(
  .init(
    tools: FrameworkTools(clock: clock), clock: clock, report: report, leave: leave))

Task { @MainActor in
  var isApp = false
  for await line in host.lines {
    // A line that is no order says nothing.
    guard let order = try? JSONDecoder().decode(Order.self, from: line) else { continue }
    // The making has a window, and so has a guest that somebody looks at. Only then is this program an app.
    if order.needsWindow, !isApp {
      isApp = true
      CFRunLoopStop(CFRunLoopGetMain())
    }
    run.take(order)
    maker.take(order)
  }
  // Either the guest has ended, or Xinu Host has.
  maker.alone()
  await run.alone()
  exit(0)
}
CFRunLoopRun()
NSApplication.shared.setActivationPolicy(.accessory)
NSApplication.shared.run()
