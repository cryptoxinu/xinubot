import Foundation
import HelperCore
import MacCore
import OwnMac

// xinu-vm: runs the one macOS guest of a bot (L60a). Xinu Host starts it and speaks with it on descriptor 3; it takes no
// arguments and no credential any other way. It ends with its guest, and the guest ends with it.

umask(0o077)
signal(SIGPIPE, SIG_IGN)
guard CommandLine.arguments.count == 1, fcntl(3, F_GETFD) >= 0 else { exit(2) }
let host = LineChannel(descriptor: 3)
let run = GuestRun(
  .init(
    make: { folder, size, ended in
      try FrameworkMachine(folder: folder, helper: nil, size: size, ended: ended)
    },
    clock: SystemClock(),
    report: { report in
      if let line = try? JSONEncoder().encode(report) { host.send(line) }
    },
    leave: {
      // What was said last goes out before the end.
      host.closeAfterWrites(.exit)
    }))
for await line in host.lines {
  // A line that is no order says nothing.
  if let order = try? JSONDecoder().decode(Order.self, from: line) { run.take(order) }
}
// Either the guest has ended, or Xinu Host has.
await run.alone()
exit(0)
