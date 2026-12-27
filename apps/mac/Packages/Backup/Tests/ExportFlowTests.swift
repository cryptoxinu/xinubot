import Foundation
import HelperCore
import HelperTestSupport
import Synchronization
import Testing
import XinuSigning

@testable import Backup

@MainActor @Suite("open-export") struct ExportFlowTests {
  /// In place of the program: what it was started with, and what it says.
  final class Program: CommandRunner {
    struct Start: Equatable {
      var path = ""
      var arguments: [String] = []
      var input = ""
    }
    let starts = Mutex<[Start]>([])
    let answer: CommandResult?
    init(_ output: String, status: Int32 = 0) {
      answer = CommandResult(status: status, output: output)
    }
    func run(_ path: String, _ arguments: [String]) async -> CommandResult? { nil }
    func run(_ path: String, _ arguments: [String], input: Data) async -> CommandResult? {
      starts.withLock {
        $0.append(
          Start(path: path, arguments: arguments, input: String(decoding: input, as: UTF8.self)))
      }
      return answer
    }
  }

  private let file = URL(filePath: "/nowhere/Xinu Work 2026-12-25.tar.age")
  private let place = URL(filePath: "/nowhere/else")

  private func flow(_ program: Program, isWhole: Bool = true) -> ExportFlow {
    ExportFlow(
      opener: ExportOpener(
        runtime: "/app/xinud", program: "/app/export-opener.mjs", commands: program,
        isWhole: { isWhole }), clock: SystemClock())
  }

  @Test func theKeyGoesInNoArgument() async {
    let program = Program(
      "{\"ready\":true}\n{\"files\":12,\"space\":\"work\",\"at\":1798156800000}\n")
    let flow = flow(program)
    let key = ExportKey()
    flow.take(file)
    flow.key.typed = key.text.lowercased()
    flow.open(in: place)
    #expect(flow.stage == .opening)
    await flow.work?.value
    let folder = place.appending(path: "Xinu Work 2026-12-25")
    #expect(
      flow.stage
        == .opened(.init(folder: folder, files: 12, space: "work", at: 1_798_156_800_000)))
    #expect(flow.key.typed.isEmpty)
    let start = program.starts.withLock { $0.first }
    #expect(start?.path == "/app/xinud" && start?.input == key.text.lowercased())
    #expect(
      start?.arguments == [
        "--disable-sigusr1", "/app/export-opener.mjs", "/nowhere/Xinu Work 2026-12-25.tar.age",
        "/nowhere/else/Xinu Work 2026-12-25",
      ])
  }

  @Test func whatTheProgramRefusesIsSaidAndTheKeyStays() async {
    let flow = flow(
      Program(
        "{\"ready\":true}\n{\"error\":\"This key belongs to another export.\"}\n", status: 1))
    flow.take(file)
    let typed = ExportKey().text
    flow.key.typed = typed
    flow.open(in: place)
    await flow.work?.value
    #expect(flow.stage == .key(file) && flow.key.typed == typed)
    #expect(flow.fault == "This key belongs to another export.")
  }

  @Test func noProgramRunsForAKeyThatIsNone() async {
    let program = Program("")
    let flow = flow(program)
    flow.take(file)
    var letters = Array(ExportKey().text)
    letters[0] = letters[0] == "2" ? "3" : "2"
    flow.key.typed = String(letters)
    #expect(!flow.isKey() && flow.fault == "A letter of the key is wrong.")
    flow.open(in: place)
    #expect(flow.stage == .key(file) && program.starts.withLock { $0.isEmpty })
    // The paper of the backups opens it too, and an export says so when it is of another day.
    flow.key.typed = RecoveryKey.make().text
    #expect(flow.isKey())
  }

  @Test func aChangedAppGetsNoKey() async {
    let program = Program("{\"files\":1,\"space\":\"work\",\"at\":1}")
    let flow = flow(program, isWhole: false)
    flow.take(file)
    flow.key.typed = ExportKey().text
    flow.open(in: place)
    await flow.work?.value
    #expect(program.starts.withLock { $0.isEmpty } && flow.fault?.contains("changed") == true)
  }

  @Test func aProgramThatSaysNothingOpenedNothing() async {
    for said in ["", "{\"ready\":true}\n", "a warning"] {
      let flow = flow(Program(said))
      flow.take(file)
      flow.key.typed = ExportKey().text
      flow.open(in: place)
      await flow.work?.value
      #expect(flow.fault == ExportOpener.Refused.unknown.words, "“\(said)”")
    }
  }

  @Test func theFolderIsANewOne() {
    let taken: Set = ["Xinu Work", "Xinu Work 2", "plain"]
    let name = { (file: String) in
      ExportFlow.folder(for: URL(filePath: "/a/\(file)"), in: URL(filePath: "/a")) {
        taken.contains($0.lastPathComponent)
      }.lastPathComponent
    }
    #expect(name("Xinu Work.tar.age") == "Xinu Work 3")
    #expect(name("mine.age") == "mine")
    #expect(name("plain") == "plain 2")
    #expect(name(".tar.age") == "Xinu Export")
  }

  @Test func aToolGetsItsInputAndNotByItsArguments() async {
    let said = await SystemCommands().run("/bin/cat", [], input: Data("a key".utf8))
    #expect(said == CommandResult(status: 0, output: "a key"))
    // One that reads nothing and is gone at once does not end us.
    let long = Data(repeating: 65, count: 1_000_000)
    #expect(await SystemCommands().run("/usr/bin/true", [], input: long)?.status == 0)
  }
}
