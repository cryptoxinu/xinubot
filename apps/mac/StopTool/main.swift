import DaemonHost
import Foundation
import HelperCore

// xinu-stop: ends everything of Xinu Bot on this Mac, also when the daemon hangs. It takes no arguments.
// Exit 0 when nothing of ours runs any more.

func say(_ text: String) { FileHandle.standardError.write(Data("xinu-stop: \(text)\n".utf8)) }

guard CommandLine.arguments.count == 1 else {
  say("it takes no arguments")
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
  say("it is not inside Xinu Host")
  exit(1)
}
umask(0o077)
// Closing the terminal, or the end of the app that started it, does not stop a Stop.
signal(SIGHUP, SIG_IGN)
setsid()
let data = URL.applicationSupportDirectory.appending(path: "XinuBot", directoryHint: .isDirectory)
let app = contents.deletingLastPathComponent().path(percentEncoded: false)
let others = SystemProcesses().accounts(running: app.hasSuffix("/") ? String(app.dropLast()) : app)
  .subtracting([getuid()])
// An installation belongs to one account, and only that one can end it.
let isElsewhere = !others.isEmpty
if isElsewhere && !FileManager.default.fileExists(atPath: data.path(percentEncoded: false)) {
  say("nothing was stopped. Xinu Bot runs in another account of this Mac: run this command there.")
  exit(1)
}
let core = StopCore(
  run: RunFolder(data: data), labels: [label], launchd: SystemLaunchd(), table: SystemProcesses(),
  clock: SystemClock())
if await core.stop() {
  say("stopped. Nothing starts at login until you open Xinu Host and start it.")
  if isElsewhere { say("The Xinu Bot of another account of this Mac goes on.") }
  exit(0)
}
say("something still runs, or the mark could not be written. Restart the Mac to be sure.")
exit(1)
