import Foundation
import HelperCore
import Testing

@testable import DaemonHost

/// Real commands in the real sandbox (R-730, point 6).
@Suite("lent.shell", .timeLimit(.minutes(1))) struct LentShellTests {
  private let scratch: Scratch
  private let home: String
  init() throws {
    scratch = try Scratch()
    let made = scratch.url.appending(path: "home")
    for name in ["work", "other", ".hidden", "Library/Mail", "host/data"] {
      try FileManager.default.createDirectory(
        at: made.appending(path: name), withIntermediateDirectories: true)
    }
    home = SandboxText.real(made.path(percentEncoded: false))
    try Data("mine".utf8).write(to: URL(filePath: "\(home)/other/letter.txt"))
    try Data("KEY=1".utf8).write(to: URL(filePath: "\(home)/work/.env"))
  }

  private func shell() throws -> LentShell {
    LentShell(
      folder: try LentFolder("~/work", home: home, closed: []),
      scraps: scratch.url.appending(path: "scraps"), clock: SystemClock())
  }
  private func runs(_ command: String, in shell: LentShell, _ number: Int = 1) async throws
    -> LentShell.Piece
  {
    try await shell.start(number, command, minutes: 1)
    return try await shell.look(number, from: 0, wait: 20)
  }

  // MARK: The folder

  @Test(arguments: [
    "/", "~", "~/", "~/Library", "~/library/Mail", "~/.hidden", "/Volumes", "/usr/local", "~/host",
    "~/host/data", "~/work/../../home",
  ])
  func suchAFolderIsNeverLent(_ given: String) {
    #expect(throws: HelperFailure.self) {
      try LentFolder(given, home: home, closed: ["\(home)/host/data"])
    }
  }
  @Test func aFolderIsKnownByItsRealPath() throws {
    #expect(try LentFolder("~/work", home: home, closed: []).path == "\(home)/work")
    #expect(try LentFolder("\(home)/work/", home: home, closed: []).path == "\(home)/work")
    let link = "\(home)/work/way"
    try FileManager.default.createSymbolicLink(
      atPath: link, withDestinationPath: "\(home)/Library/Mail")
    #expect(throws: HelperFailure.self) { try LentFolder(link, home: home, closed: []) }
    #expect(throws: HelperFailure.self) { try LentFolder("work", home: home, closed: []) }
    #expect(throws: HelperFailure.self) { try LentFolder("~/none", home: home, closed: []) }
    #expect(throws: HelperFailure.self) {
      try LentFolder("~/other/letter.txt", home: home, closed: [])
    }
  }
  @Test func anotherDiskIsNotLentWhole() {
    let may = { LentFolder.mayBeLent($0, home: "/homes/lake", closed: ["/Volumes/Safe/lake"]) }
    #expect(may("/Volumes/Work/site") && may("/homes/lake/site"))
    #expect(!may("/Volumes/Work") && !may("/homes/lakeside/site") && !may("/homes"))
    #expect(!may("/Volumes/Safe/lake/data") && !may("/volumes/safe/LAKE"))
  }

  // MARK: The commands

  @Test func itReadsAndWritesThereAndNowhereElse() async throws {
    let shell = try shell()
    let made = try await runs("echo one > a.txt; cat a.txt; pwd; exit 3", in: shell)
    #expect(made.text == "one\n\(home)/work\n" && made.code == 3 && made.end == .itself)
    #expect(made.bytes == made.next)
    // The control: the same file is there for this test.
    #expect(FileManager.default.isReadableFile(atPath: "\(home)/other/letter.txt"))
    for (n, command) in [
      "cat '\(home)/other/letter.txt'", "ls '\(home)'", "echo x > '\(home)/other/new'",
      "cat .env", "ln -s '\(home)/other' way && cat way/letter.txt", "rm -rf '\(home)/work'",
    ].enumerated() {
      let refused = try await runs(command, in: shell, 10 + n)
      #expect(refused.code != 0 && refused.code != nil, "\(command): \(refused.text)")
      #expect(!refused.text.contains("mine") && !refused.text.contains("KEY=1"))
    }
    #expect(FileManager.default.fileExists(atPath: "\(home)/work"))
    let scraps = try await runs("echo x > \"$TMPDIR/x\" && cat \"$TMPDIR/x\"", in: shell, 30)
    #expect(scraps.text == "x\n")
    await shell.end()
    #expect(!FileManager.default.fileExists(atPath: scratch.url.appending(path: "scraps").path))
  }

  @Test func itHasNoNetwork() async throws {
    let here = try Listener(on: [127, 0, 0, 1])
    let nc = "/usr/bin/nc -z -w 2 127.0.0.1 \(here.port)"
    let control = try #require(
      await SystemCommands().run("/usr/bin/nc", ["-z", "-w", "2", "127.0.0.1", "\(here.port)"]))
    #expect(control.status == 0)
    let shell = try shell()
    #expect(try await runs(nc, in: shell).code != 0)
    await shell.end()
    withExtendedLifetime(here) {}
  }

  @Test func whatItStartedEndsWithIt() async throws {
    let shell = try shell()
    let first = try await runs("(sleep 1; echo late > late.txt) & echo first", in: shell)
    #expect(first.text == "first\n" && first.end == .itself)
    try await shell.start(2, "echo on; sleep 50", minutes: 1)
    let running = try await shell.look(2, from: 0, wait: 0.5)
    #expect(running.end == nil && running.text == "on\n")
    try await shell.stop(2)
    let stopped = try await shell.look(2, from: running.next, wait: 10)
    #expect(stopped.end == .stop && stopped.text.isEmpty && stopped.code == nil)
    try await Task.sleep(for: .seconds(1.5))
    #expect(!FileManager.default.fileExists(atPath: "\(home)/work/late.txt"))
    await shell.end()
    await #expect(throws: HelperFailure.self) { try await shell.start(3, "true", minutes: 1) }
  }

  @Test func whatACommandPrintsIsNeverAReportOfAFailedStart() async throws {
    let line = #"{"event":"start.failed","step":"example","message":"a line of output"}"#
    let output = Lines()
    let scraps = URL(filePath: "\(home)/scraps")
    let plan = LaunchPlan(
      lent: ["/bin/sh", "-c", "echo '\(line)' >&2"],
      profile: LentSandbox.profile(folder: "\(home)/work", scraps: "\(home)/scraps"), data: scraps)
    let command = try Launcher.start(plan, log: { output.add($0) })
    #expect(await command.ended() == DaemonExit(code: 0))
    #expect(output.text == line + "\n")
  }

  @Test func muchTextComesInPiecesAndNotWithoutEnd() async throws {
    let shell = try shell()
    let first = try await runs("yes long | head -c 6000000", in: shell)
    #expect(first.next == LentShell.mostSaid)
    #expect(first.text == String(repeating: "long\n", count: LentShell.mostSaid / 5))
    #expect(first.bytes == 6_000_000)
    #expect(first.code == 0)
    let last = try await shell.look(1, from: LentShell.mostKept, wait: 0)
    #expect(last.text.isEmpty && last.next == LentShell.mostKept)
    await shell.end()
  }

  @Test func noLetterIsCutInHalf() {
    let euro = Data("a€".utf8)
    #expect(LentShell.whole(euro) == euro)
    #expect(LentShell.whole(euro.dropLast()) == Data("a".utf8))
    #expect(LentShell.whole(euro.dropLast(2)) == Data("a".utf8))
    #expect(LentShell.whole(Data()) == Data())
  }
}
