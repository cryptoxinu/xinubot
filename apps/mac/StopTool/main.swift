import DaemonHost
import Foundation
import HelperCore

// xinu-stop: ends everything of Xinu Bot in this account, also when the daemon hangs. It takes no arguments from the
// owner. Exit 0 only when it saw that nothing of ours runs any more and nothing starts by itself.

func say(_ text: String, to file: FileHandle = .standardError) {
  try? file.write(contentsOf: Data("\(text)\n".utf8))
}

let isFromMenu = CommandLine.arguments.dropFirst() == [StopProcess.argument]
guard CommandLine.arguments.count == 1 || isFromMenu else {
  say("xinu-stop: it takes no arguments")
  exit(2)
}
// The app whose folder this program lies in.
var length: UInt32 = 0
_NSGetExecutablePath(nil, &length)
var buffer = [CChar](repeating: 0, count: Int(length))
_NSGetExecutablePath(&buffer, &length)
let program = URL(
  filePath: String(decoding: buffer.prefix { $0 != 0 }.map(UInt8.init(bitPattern:)), as: UTF8.self)
).resolvingSymlinksInPath()
let contents = program.deletingLastPathComponent().deletingLastPathComponent()
let info = NSDictionary(contentsOf: contents.appending(path: "Info.plist")) as? [String: Any]
guard let label = info?["XinuAgentLabel"] as? String, !label.isEmpty else {
  say("xinu-stop: it is not inside Xinu Host")
  exit(1)
}
umask(0o077)
// Closing the terminal, or the end of the app that started it, does not stop a Stop.
signal(SIGHUP, SIG_IGN)
signal(SIGPIPE, SIG_IGN)
setsid()
let app = contents.deletingLastPathComponent().path(percentEncoded: false)
let stop = StopCommand(
  run: RunFolder(data: DataRoot.folder), labels: [label],
  app: app.hasSuffix("/") ? String(app.dropLast()) : app, launchd: SystemLaunchd(),
  table: SystemProcesses(), clock: SystemClock())
var orderlyEnd: (@Sendable () async -> Void)?
if isFromMenu {
  orderlyEnd = {
    say("noted", to: .standardOutput)
    // The app closes our input when the daemon had its chance, and so does its end.
    let (end, sink) = AsyncStream.makeStream(of: Void.self)
    Thread.detachNewThread {
      var byte: UInt8 = 0
      while read(0, &byte, 1) > 0 {}
      sink.finish()
    }
    for await _ in end {}
  }
}
let answer = await stop(after: orderlyEnd)
if !answer.done.isEmpty { say(answer.done, to: .standardOutput) }
if !answer.warning.isEmpty { say(answer.warning) }
exit(answer.code)
