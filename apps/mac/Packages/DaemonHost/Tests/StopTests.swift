import Foundation
import HelperCore
import HelperTestSupport
import Synchronization
import Testing

@testable import DaemonHost

private let all: Set<Int32> = [SIGTERM, SIGKILL]

private final class StopBench: Sendable {
  let scratch: Scratch
  let run: RunFolder
  let table: StubTable
  let launchd = StubLaunchd()
  let clock = TestClock()
  /// The processes of the system in which the bot's Mac runs, for as long as they stand in the table.
  let machines = Mutex<[Int32]>([])

  init(_ rows: [Int32: StubTable.Row] = [:]) throws {
    scratch = try Scratch()
    run = RunFolder(data: scratch.url)
    table = StubTable(rows)
  }
  func core(_ table: (any ProcessTable)? = nil, _ clock: (any HostClock)? = nil) -> StopCore {
    StopCore(
      run: run, labels: ["our.job"], app: "/A.app", launchd: launchd, table: table ?? self.table,
      clock: clock ?? self.clock,
      machines: { [self] in
        machines.withLock { $0 }.filter { pid in self.table.rows.withLock { $0[pid] != nil } }
      })
  }
  func stop() async -> StopOutcome {
    let core = core()
    return await finish(clock) { await core.stop() }
  }
  func command() async -> StopCommand.Answer {
    let command = StopCommand(
      run: run, labels: ["our.job"], app: "/A.app", launchd: launchd, table: table, clock: clock,
      name: { $0 == getuid() ? "bot" : "other" },
      label: { $0 == "/Applications/Second/Xinu Host.app" ? "their.job" : nil })
    return await finish(clock) { await command() }
  }
  func add(_ pid: Int32, _ start: Int, _ role: String = "daemon", group: Bool = true) throws {
    try run.add(
      .init(
        pid: pid, startedAt: start, role: role, group: group, startedMicros: 0, boot: "boot 1"))
  }
  var living: [Int32] { table.rows.withLock { $0.keys.sorted() } }
  var signalled: Set<Int32> { Set(table.signals.withLock { $0.map(\.pid) }) }
}

@Suite("stop-hung") struct StopTests {
  @Test func onlyRecordedProcessesEnd() async throws {
    let b = try StopBench([
      10: .init(start: 5, group: 10, obeys: all),
      11: .init(start: 6, group: 11, obeys: [SIGKILL]),
      12: .init(start: 7, group: 11, obeys: all),
      // The number of an old record, now of a program that is not ours.
      13: .init(start: 900, group: 13, obeys: all),
      14: .init(start: 901, group: 13, obeys: all),
      // A child whose leader is gone.
      16: .init(start: 9, group: 15, obeys: all),
      17: .init(start: 1, group: 17, obeys: all),
      // It began in the same second as the one that was recorded.
      18: .init(start: 8, micros: 5, group: 18, obeys: all),
    ])
    for (pid, start, role) in [
      (Int32(11), 6, "daemon"), (10, 5, "host"), (13, 8, "browser"), (15, 8, "job"), (18, 8, "job"),
    ] {
      try b.add(pid, start, role, group: role != "host")
    }
    #expect(await b.stop() == StopOutcome())
    #expect(b.living == [13, 14, 17, 18])
    let signals = b.table.signals.withLock { $0 }
    #expect(signals.first?.pid == 10)
    #expect(signals.last?.pid == 11 && signals.last?.signal == SIGKILL)
    #expect(b.launchd.calls.withLock { $0 } == ["disable our.job", "unload our.job"])
    #expect(b.run.mark == .stopped)
    #expect(b.run.records().all.isEmpty)
  }

  @Test func aSuspendedDaemonAndItsChildEnd() async throws {
    let b = try StopBench()
    let daemon = try shell("trap '' TERM; /bin/sleep 600 & echo ready >&3; wait").launch()
    for await _ in daemon.channel.lines { break }
    let table = SystemProcesses()
    guard case .there(let facts) = table.look(daemon.pid) else { throw CancellationError() }
    try b.run.add(.init(pid: daemon.pid, facts, role: "daemon", group: true, boot: table.boot()))
    kill(daemon.pid, SIGSTOP)
    let began = ContinuousClock.now
    #expect(await b.core(table, SystemClock()).stop().isStopped)
    #expect(ContinuousClock.now - began < .seconds(8))
    #expect(await daemon.ended() == DaemonExit(code: nil))
    #expect(table.members(of: daemon.pid)?.isEmpty == true)
  }

  @Test func whatWillNotEndIsSaid() async throws {
    let b = try StopBench([10: .init(start: 5, group: 10, obeys: [])])
    try b.add(10, 5, group: false)
    #expect(await b.stop() == StopOutcome(stillRuns: true))
    #expect(b.run.records().all.count == 1)
    #expect(b.run.mark == .incomplete)
  }

  /// It is in none of our records and in no folder of ours, and holds the memory and the disk of the bot's Mac.
  @Test func theProcessOfTheBotsMacEndsToo() async throws {
    let cases: [(Set<Int32>, StopOutcome)] = [(all, .init()), ([], .init(stillRuns: true))]
    for (obeys, outcome) in cases {
      let b = try StopBench([
        90: .init(start: 5, group: 90, obeys: obeys), 91: .init(start: 5, group: 91, obeys: all),
      ])
      b.machines.withLock { $0 = [90] }
      #expect(await b.stop() == outcome)
      #expect(b.table.signals.withLock { $0.map(\.pid) } == [90])
      #expect(b.table.signals.withLock { $0.map(\.signal) } == [SIGKILL])
      #expect(b.run.mark == (outcome.isStopped ? .stopped : .incomplete))
    }
  }

  @Test func aRecordOfAnotherStartOfTheMacIsOver() async throws {
    let b = try StopBench([12: .init(start: 9, group: 11, obeys: all)])
    try b.add(11, 6)
    b.table.started.withLock { $0 = "boot 2" }
    #expect(await b.stop().isStopped)
    #expect(b.living == [12])
  }
}

@Suite("stop-certain") struct StopCertainTests {
  /// Each of these once ended as "stopped".
  @Test func whatIsNotKnownIsNeverStopped() async throws {
    let cases: [(String, (StopBench) throws -> Void, StopOutcome)] = [
      ("the process", { $0.table.blind.withLock { $0.pids = [10] } }, .init(isUnclear: true)),
      ("its group", { $0.table.blind.withLock { $0.groups = true } }, .init(isUnclear: true)),
      ("the programs", { $0.table.blind.withLock { $0.programs = true } }, .init(isUnclear: true)),
      (
        "a damaged record", { try $0.scratch.write("run/processes/9.json", "{") },
        .init(isUnclear: true)
      ),
      (
        "another account's process in the group",
        {
          $0.table.rows.withLock { $0[12] = .init(start: 7, group: 10, obeys: all, account: 0) }
        }, .init(isUnclear: true)
      ),
      (
        "whether the job is loaded",
        {
          $0.launchd.job.withLock { $0 = .init(isLoaded: nil, isDisabled: false, obeys: false) }
        },
        .init(isUnclear: true, mayStartAgain: true)
      ),
      (
        "a job that stays loaded", { $0.launchd.job.withLock { $0.obeys = false } },
        .init(stillRuns: true, mayStartAgain: true)
      ),
      (
        "a program without a record",
        {
          $0.table.rows.withLock {
            $0[20] = .init(start: 7, group: 20, obeys: all, program: "/A.app/Contents/x")
          }
        }, .init(stillRuns: true)
      ),
    ]
    for (name, change, expected) in cases {
      let b = try StopBench([10: .init(start: 5, group: 10, obeys: all)])
      try b.add(10, 5)
      try change(b)
      #expect(await b.stop() == expected, "\(name)")
      #expect(b.run.mark == .incomplete, "\(name)")
      #expect(!expected.sentence.lowercased().contains("stopped"))
      #expect(!b.signalled.contains(12) && !b.signalled.contains(20))
    }
  }

  @Test func aFolderThatCannotBeReadIsNotEmpty() async throws {
    let b = try StopBench()
    try b.add(10, 5)
    let folder = b.run.folder.appending(path: "processes").path()
    chmod(folder, 0)
    defer { chmod(folder, 0o700) }
    #expect(!b.run.records().isWhole)
    #expect(await b.stop().isUnclear)
  }

  @Test func aRecordThatStaysIsNotAnEndSeen() async throws {
    let b = try StopBench([10: .init(start: 5, group: 10, obeys: all)])
    try b.add(10, 5)
    let folder = b.run.folder.appending(path: "processes").path()
    // It can be read, and nothing in it can be removed.
    chmod(folder, 0o500)
    defer { chmod(folder, 0o700) }
    #expect(await b.stop() == StopOutcome(isUnclear: true))
    #expect(b.living.isEmpty)
    #expect(b.run.mark == .incomplete)
    chmod(folder, 0o700)
    #expect(await b.stop().isStopped)
    #expect(b.run.records().all.isEmpty && b.run.mark == .stopped)
  }

  /// Without the start of the Mac nobody can say that the group is still the one that was recorded.
  @Test func aGroupWithoutItsLeaderNeedsTheSameStartOfTheMac() async throws {
    for (recorded, now) in [(nil, "boot 1"), ("boot 1", nil), (nil, nil)] as [(String?, String?)] {
      let b = try StopBench([12: .init(start: 9, group: 11, obeys: all)])
      try b.run.add(
        .init(pid: 11, startedAt: 6, role: "job", group: true, startedMicros: 0, boot: recorded))
      b.table.started.withLock { $0 = now }
      #expect(await b.stop() == StopOutcome(isUnclear: true))
      #expect(b.living == [12] && b.signalled.isEmpty)
      #expect(b.run.records().all.count == 1)
    }
    // A leader that is there with the time of its record is known without it, and so is its group.
    let b = try StopBench([
      11: .init(start: 6, group: 11, obeys: all), 12: .init(start: 9, group: 11, obeys: all),
    ])
    try b.run.add(.init(pid: 11, startedAt: 6, role: "job", group: true, startedMicros: 0))
    #expect(b.table.remains(of: b.run.records().all[0]).ours == [11, 12])
  }

  @Test func whatIsRecordedAtTheVeryEndCounts() async throws {
    let b = try StopBench()
    let run = b.run
    // launchd is asked after the processes have ended, and something still begins there.
    b.launchd.whenAsked.withLock {
      $0 = {
        try? run.add(
          .init(pid: 30, startedAt: 7, role: "job", group: true, startedMicros: 0, boot: "boot 1"))
      }
    }
    b.table.rows.withLock { $0[30] = .init(start: 7, group: 30, obeys: []) }
    #expect(await b.stop() == StopOutcome(stillRuns: true))
    #expect(b.run.mark == .incomplete)
  }

  @Test func withoutItsMarkItMayStartAgain() async throws {
    let b = try StopBench()
    // A file where the folder should be.
    try b.scratch.write("run", "")
    let outcome = await b.stop()
    #expect(outcome.mayStartAgain)
    #expect(outcome.sentence.contains("keep this account logged out"))
    #expect(b.launchd.calls.withLock { $0.first } == "disable our.job")
  }

  @Test func aMarkThatCannotBeReadStartsNothing() throws {
    let b = try StopBench()
    #expect(b.run.mark == .none)
    try b.run.markStopped()
    #expect(b.run.mark == .stopped)
    try b.scratch.write("run/stopped", "x")
    #expect(b.run.mark == .incomplete && b.run.isStopped)
  }
}

@Suite("stop-accounts") struct StopAccountTests {
  private let host = "/A.app/Contents/MacOS/Xinu Host"

  @Test func anotherAccountsBotIsNotOurs() async throws {
    let b = try StopBench([10: .init(start: 5, group: 10, obeys: all, account: 0, program: host)])
    b.launchd.job.withLock { $0.isLoaded = false }
    // An old data folder and a record of long ago do not make it ours.
    try b.add(9, 1)
    let answer = await b.command()
    #expect(answer.code == 1 && answer.done.isEmpty)
    #expect(answer.warning.contains("runs in the account other of this Mac, not in bot"))
    #expect(b.run.mark == .none)
    #expect(b.launchd.calls.withLock { $0.isEmpty })
    #expect(b.living == [10])
  }

  @Test func withBothTheAnswerSaysWhichOneStopped() async throws {
    let b = try StopBench([
      10: .init(start: 5, group: 10, obeys: all, account: 0, program: host),
      11: .init(start: 5, group: 11, obeys: all, program: host),
    ])
    try b.add(11, 5, "host")
    let answer = await b.command()
    #expect(answer.code == 0)
    #expect(answer.done.hasPrefix("Stopped in the account bot."))
    #expect(answer.warning == "The Xinu Bot of the account other of this Mac goes on.")
    #expect(b.living == [10])
  }

  @Test func aListThatCannotBeReadIsUnknown() async throws {
    let b = try StopBench()
    b.table.blind.withLock { $0.programs = true }
    let answer = await b.command()
    #expect(answer.code == 1 && answer.done.isEmpty)
    #expect(b.run.mark == .incomplete)
  }

  @Test func theProgramsOfEveryAccountAreSeen() throws {
    let table = SystemProcesses()
    // It belongs to root, so this looks past our own account.
    let found = try #require(table.programs { $0 == "/sbin/launchd" })
    #expect(found.contains { $0.account == 0 && $0.pid == 1 })
    #expect(table.programs(ofHostAt: "/sbin")?.contains { $0.pid == 1 } == true)
    #expect(table.programs(ofHostAt: "/sbin/launch")?.contains { $0.pid == 1 } == false)
  }
}

@Suite("stop-elsewhere") struct StopElsewhereTests {
  private let second = "/Applications/Second/Xinu Host.app"

  @Test func aCopyInAnotherFolderEndsAsItIsRecorded() async throws {
    let b = try StopBench([
      10: .init(start: 5, group: 10, obeys: all, program: "\(second)/Contents/MacOS/Xinu Host"),
      11: .init(start: 6, group: 11, obeys: all, program: "\(second)/Contents/Helpers/xinud"),
    ])
    try b.add(10, 5, "host", group: false)
    try b.add(11, 6)
    let answer = await b.command()
    #expect(answer.code == 0 && answer.warning.isEmpty)
    #expect(b.living.isEmpty)
    // The job that would start that copy again at login is off too.
    let calls = b.launchd.calls.withLock { $0 }
    #expect(calls.prefix(2) == ["disable our.job", "disable their.job"])
    #expect(calls.contains("unload their.job"))
  }

  /// It may be called as ours is and still be somebody else's.
  @Test func aCopyWithoutARecordIsNamedAndNeverSignalled() async throws {
    let b = try StopBench([
      10: .init(start: 5, group: 10, obeys: all, program: "\(second)/Contents/MacOS/Xinu Host"),
      // The number was recorded for a process that has ended since.
      11: .init(start: 90, group: 11, obeys: all, program: "\(second)/Contents/Helpers/xinud"),
    ])
    try b.add(11, 6)
    let answer = await b.command()
    #expect(answer.code == 1 && answer.done.isEmpty)
    #expect(answer.warning.contains("still runs, from \(second)."))
    #expect(b.signalled.isEmpty)
    #expect(b.living == [10, 11])
    #expect(b.run.mark == .incomplete)
    // Nor is the job touched that its folder names.
    #expect(!b.launchd.calls.withLock { $0.contains { $0.hasSuffix("their.job") } })
  }

  @Test func onlyAWholeNameIsACopy() {
    #expect(HostCopy.folder(of: "\(second)/Contents/MacOS/x") == second)
    for path in ["/A/Not Xinu Host.app/x", "/A/Xinu Host.app", "/A/Xinu Host.app.old/x", ""] {
      #expect(HostCopy.folder(of: path) == nil, "\(path)")
    }
  }
}

@Suite("launchd") struct LaunchdTests {
  private struct Answers: CommandRunner {
    var result: CommandResult?
    func run(_ path: String, _ arguments: [String]) async -> CommandResult? { result }
  }
  private func launchd(_ status: Int32, _ output: String = "") -> SystemLaunchd {
    SystemLaunchd(commands: Answers(result: .init(status: status, output: output)))
  }

  @Test func onlyAKnownAnswerCounts() async {
    #expect(await launchd(0).isLoaded("a") == true)
    #expect(await launchd(113).isLoaded("a") == false)
    #expect(await launchd(1).isLoaded("a") == nil)
    let none = SystemLaunchd(commands: Answers())
    #expect(await none.isLoaded("a") == nil)
    #expect(await none.isDisabled("a") == nil)
    #expect(await none.disable("a") == false)
    let list = "\n\tdisabled services = {\n\t\t\"a\" => disabled\n\t\t\"b\" => enabled\n\t}\n"
    #expect(await launchd(0, list).isDisabled("a") == true)
    #expect(await launchd(0, list).isDisabled("b") == false)
    #expect(await launchd(0, list).isDisabled("c") == false)
    #expect(await launchd(0, "something else").isDisabled("a") == nil)
  }

  @Test func theAnswersOfThisMacAreOfThatForm() async {
    // Reads only, of a job that does not exist.
    #expect(await SystemLaunchd().isLoaded("no.such.job.of.xinu") == false)
    #expect(await SystemLaunchd().isDisabled("no.such.job.of.xinu") == false)
  }
}
