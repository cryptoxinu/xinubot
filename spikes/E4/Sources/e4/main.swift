import AppKit
import ApplicationServices
import GuestCore

let given = CommandLine.arguments
guard given.count == 5, let rounds = Int(given[3]) else {
  print("usage: e4 <work folder> <address of the pages> <rounds> <file for the figures>")
  exit(2)
}
guard ThisGuest.isVirtual else {
  print("E4: this experiment runs only inside a virtual guest, so nothing was measured")
  exit(3)
}
guard AXIsProcessTrusted() else {
  print("E4: the switch \"Accessibility\" is off for this program, so nothing was measured")
  exit(3)
}
let (work, site, figures) = (given[1], given[2], given[4])
Thread.detachNewThread { [work, site, figures, rounds] in
  let bench = Bench(
    work: URL(filePath: work, directoryHint: .isDirectory), site: site, rounds: rounds)
  bench.run()
  try? bench.lines.joined(separator: "\n").write(toFile: figures, atomically: true, encoding: .utf8)
  exit(0)
}
// macOS tells which program is in front only to one with a run loop.
NSApplication.shared.setActivationPolicy(.prohibited)
NSApplication.shared.run()
