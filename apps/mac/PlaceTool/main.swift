import DaemonHost
import Foundation
import HelperCore
import Placer

// xinu-place: puts a new build of Xinu Host in place for one account, and the one before back. launchd starts it as root
// from a copy that an administrator installed. Who may call it, and what it takes, stands in the package `Placer`.

func leave(_ why: String) -> Never {
  try? FileHandle.standardError.write(contentsOf: Data("xinu-place: \(why)\n".utf8))
  exit(1)
}

let words = Array(CommandLine.arguments.dropFirst())
guard words.count == 6, words[0] == "--app", words[2] == "--account", words[4] == "--work",
  let account = uid_t(words[3]), account != 0
else { leave("it is started by launchd and takes no arguments from anybody") }
guard geteuid() == 0 else { leave("it has to run as root") }
umask(0o022)

// Whoever signs this program names it. So a build needs no name before that, and this one cannot serve another team.
guard let me = SigningIdentity.ofThisProgram(), let host = me.beside("place", "host"),
  let requirement = host.requirement
else { leave("no team has signed it, so it has no names") }
let place = "\(me.identifier).\(account)"
let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? ""
let app = words[1]
// As Xinu Host itself starts: in the Applications folder, or in one folder of it.
let parts = app.split(separator: "/", omittingEmptySubsequences: false)
guard app.hasPrefix("/Applications/"), app.hasSuffix("/Xinu Host.app"),
  (3...4).contains(parts.count),
  !parts.dropFirst().contains(where: { ["", ".", ".."].contains($0) })
else { leave("this is no place for Xinu Host") }

let work = URL(filePath: words[5], directoryHint: .isDirectory)
var facts = stat()
guard lstat(words[5], &facts) == 0, facts.st_mode & S_IFMT == S_IFDIR, facts.st_uid == 0,
  facts.st_mode & 0o077 == 0
else { leave("its folder does not belong to root alone") }

let commands = SystemCommands(patience: 8 * 60)
guard
  let check = SystemBuildCheck(team: host.team, bundleId: host.identifier, commands: commands)
else { leave("this build has no names") }
let placer = Placer(
  .init(
    files: BuildFiles(
      app: URL(filePath: app, directoryHint: .isDirectory), work: work, commands: commands),
    journal: JournalFile(folder: work), check: check,
    starter: LaunchdStarter(
      account: account, label: "\(host.identifier).agent", app: app,
      commands: SystemCommands(patience: 10, grace: 1)),
    clock: SystemClock(), version: version))
// What cannot be finished now is told to whoever asks, and the next start tries it again.
let begun = Task {
  do { try await placer.begin() } catch {
    try? FileHandle.standardError.write(contentsOf: Data("xinu-place: \(error)\n".utf8))
  }
}
let service = PlaceService(
  service: place, caller: .init(requirement: requirement, account: account, app: app),
  placer: AfterStart(begun, placer))
withExtendedLifetime(service) { dispatchMain() }
