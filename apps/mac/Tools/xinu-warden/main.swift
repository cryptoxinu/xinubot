import Darwin
import Foundation
import Installations

// xinu-warden: looks every five seconds at what this Mac has left, tells the installation of the other person to give way, and
// ends it when it does not (R-246). launchd starts it as root. It takes no arguments and opens no socket, and it never reads
// or ends anything of an account that is not in the registry.

func note(_ text: String) {
  try? FileHandle.standardError.write(contentsOf: Data("xinu-warden: \(text)\n".utf8))
}
guard geteuid() == 0, CommandLine.arguments.count == 1 else {
  note("it is started by launchd as root and takes no arguments")
  exit(77)
}
umask(0o022)

let host = SystemHost()
var round = WardenRound(host)
// What it says when it fails is said once, and again only when it is something else.
var last = ""
while true {
  let began = DispatchTime.now()
  do {
    try round.step { usleep(UInt32($0) * 1000) }
    last = ""
  } catch {
    // Until it can look again its file grows old, which counts as red with everyone who reads it.
    let text = "\(error)"
    if text != last { note(text) }
    last = text
  }
  let took = Int((DispatchTime.now().uptimeNanoseconds - began.uptimeNanoseconds) / 1_000_000)
  if took < Figures.stepMs { usleep(UInt32(Figures.stepMs - took) * 1000) }
}
