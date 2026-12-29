import Darwin
import Foundation
import Installations

// xinu-install: an installation of Xinu Bot for one other person on this Mac, made, limited, stopped, changed and removed by
// its operator (07-contracts, section 14). It lies in the operator's own Xinu Host.app and runs with sudo. All that it does
// and refuses stands in the package `Installations`.

func tell(_ text: String) { print(text) }
func leave(_ why: String, _ code: Int32) -> Never {
  try? FileHandle.standardError.write(contentsOf: Data("xinu-install: \(why)\n".utf8))
  exit(code)
}

guard let asked = Asked.read(Array(CommandLine.arguments.dropFirst())) else {
  leave(Asked.usage, 64)
}
guard geteuid() == 0 else { leave("run it as an administrator, with sudo", 77) }
// Whose Mac this is: the administrator who typed sudo. Nothing here ever names that account.
guard let operatorUid = ProcessInfo.processInfo.environment["SUDO_UID"].flatMap(UInt32.init),
  operatorUid != 0
else { leave("run it with sudo from your own account, and not as root", 77) }
umask(0o022)

let program = Bundle.main.executableURL?.resolvingSymlinksInPath().path(percentEncoded: false) ?? ""
let inApp = "/Contents/MacOS/xinu-install"
guard program.hasPrefix("/Applications/"), program.hasSuffix("/Xinu Host.app\(inApp)") else {
  leave("run the one that lies in Xinu Host.app in the Applications folder", 78)
}
let command = Command(
  SystemHost(), ownApp: String(program.dropLast(inApp.count)), operatorUid: operatorUid,
  talk: .init(
    say: { tell($0) },
    ask: { question in
      print(question, terminator: " ")
      fflush(stdout)
      return readLine()
    }, wait: { usleep(UInt32($0) * 1000) }))
exit(command.run(asked))
