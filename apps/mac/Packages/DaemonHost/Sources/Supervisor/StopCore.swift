import Darwin
import Foundation
import HelperCore

/// What a Stop saw at its end.
public struct StopOutcome: Sendable, Equatable {
  /// Something of ours was still there.
  public var stillRuns = false
  /// Whether something still runs could not be found out.
  public var isUnclear = false
  /// Without the mark, or with the job still on, Xinu Bot may start again by itself.
  public var mayStartAgain = false
  /// The folders of other copies of Xinu Host from which something still runs.
  public var elsewhere: [String] = []

  public var isStopped: Bool { !stillRuns && !isUnclear && !mayStartAgain }

  /// For the terminal, when it is not complete.
  public var sentence: String {
    let what =
      stillRuns
      ? "Something of Xinu Bot still runs\(elsewhere.isEmpty ? "" : ", from \(places)")."
      : isUnclear
        ? "Whether something of Xinu Bot still runs could not be found out."
        : "Nothing of Xinu Bot runs now."
    let next =
      mayStartAgain
      ? "It may start again by itself. Restart the Mac and keep this account logged out."
      : "Restart the Mac to be sure. Nothing starts by itself after that."
    return "Stop is incomplete. \(what) \(next)"
  }
  private var places: String {
    elsewhere.formatted(.list(type: .and).locale(.init(identifier: "en_GB")))
  }
}

/// Stop, without a word to the daemon: it works when the daemon hangs (rule 19). It says "stopped" only of what it saw.
public struct StopCore: Sendable {
  public static let patience: Double = 3
  private static let step = 0.1
  /// How long an orderly end may take that the menu asked for first.
  static let orderly: Double = 20

  private let run: RunFolder
  private let labels: [String]
  private let app: String
  private let launchd: any Launchd
  private let table: any ProcessTable
  private let clock: any HostClock
  /// The processes of the system in which the bot's Mac runs. They are in no record and in no folder of ours.
  private let machines: @Sendable () -> [Int32]

  /// `app` is the folder of Xinu Host. A program of this account that runs from it, or from another copy, counts, recorded
  /// or not. Only a recorded one is ever signalled, and whatever runs the bot's Mac.
  public init(
    run: RunFolder, labels: [String], app: String, launchd: any Launchd, table: any ProcessTable,
    clock: any HostClock, machines: (@Sendable () -> [Int32])? = nil
  ) {
    let data = run.folder.deletingLastPathComponent()
    self.machines =
      machines ?? { DataRoot.machines(of: data).disks.flatMap { GuestProcess.machines(on: $0) } }
    self.run = run
    self.labels = labels
    self.app = app
    self.launchd = launchd
    self.table = table
    self.clock = clock
  }

  /// `orderlyEnd` is of a Stop from the menu. It is called once the records are known here, and returns when the daemon
  /// has had its chance to end by itself. The app then stays until all others are gone, to show it when they are not.
  public func stop(after orderlyEnd: (@Sendable () async -> Void)? = nil) async -> StopOutcome {
    let isMarked = (try? run.markStopped(.incomplete)) != nil
    // First what would start the others again.
    for label in labels { _ = await launchd.disable(label) }
    var known = run.records()
    if let orderlyEnd {
      _ = try? await within(seconds: Self.orderly, clock) { await orderlyEnd() }
      known = await end(merged(known, run.records()), .others)
      let outcome = await outcome(known, .others, isMarked)
      if outcome.stillRuns || outcome.isUnclear { return outcome }
    }
    known = await end(known, .all)
    var outcome = await outcome(known, .all, isMarked)
    if outcome.isStopped && (try? run.markStopped(.stopped)) == nil { outcome.mayStartAgain = true }
    return outcome
  }

  private enum Part {
    /// All but Xinu Host itself.
    case others
    case all

    /// The helper goes first, so that it does not start the daemon again. The mark holds it back as well.
    func of(_ known: RunFolder.Records) -> [ProcessRecord] {
      let others = known.all.filter { $0.role != "host" }
      return self == .others ? others : known.all.filter { $0.role == "host" } + others
    }
  }

  private func merged(_ a: RunFolder.Records, _ b: RunFolder.Records) -> RunFolder.Records {
    .init(all: a.all + b.all.filter { !a.all.contains($0) }, isWhole: a.isWhole && b.isWhole)
  }

  private func ours(_ known: RunFolder.Records, _ part: Part) -> [Int32] {
    part.of(known).flatMap { table.remains(of: $0).ours }
  }

  /// Asks, waits, and ends by force what is left, also of what was recorded while it waited.
  private func end(_ known: RunFolder.Records, _ part: Part) async -> RunFolder.Records {
    for pid in ours(known, part) { table.signal(pid, SIGTERM) }
    if part == .all { for label in labels { await launchd.unload(label) } }
    for _ in 0..<Int(Self.patience / Self.step) where !ours(known, part).isEmpty {
      try? await clock.sleep(seconds: Self.step)
    }
    let all = merged(known, run.records())
    for pid in ours(all, part) { table.signal(pid, SIGKILL) }
    for _ in 0..<20 where !ours(all, part).isEmpty { try? await clock.sleep(seconds: Self.step) }
    await endMachines()
    return all
  }

  /// The one of the system goes by itself once `xinu-vm` has gone. Nobody can speak with one that does not.
  private func endMachines() async {
    for _ in 0..<10 where !machines().isEmpty { try? await clock.sleep(seconds: Self.step) }
    for pid in machines() { table.signal(pid, SIGKILL) }
    for _ in 0..<20 where !machines().isEmpty { try? await clock.sleep(seconds: Self.step) }
  }

  /// Looks at everything once more. A record stays until nothing of its process is left, and while one is there, or one
  /// that is not needed cannot be removed, nobody says that everything ended.
  private func outcome(
    _ known: RunFolder.Records, _ part: Part, _ isMarked: Bool
  ) async -> StopOutcome {
    var outcome = StopOutcome(mayStartAgain: !isMarked)
    for label in labels {
      if await launchd.isDisabled(label) != true { outcome.mayStartAgain = true }
      // The job is the app itself.
      guard part == .all else { continue }
      switch await isUnloaded(label) {
      case true: break
      case false: outcome.stillRuns = true
      case nil: outcome.isUnclear = true
      }
    }
    // launchd took its time, so the processes come after it.
    let written = run.records()
    let all = merged(known, written)
    if !all.isWhole { outcome.isUnclear = true }
    if !machines().isEmpty { outcome.stillRuns = true }
    for record in part.of(all) {
      let remains = table.remains(of: record)
      if remains.state == .there { outcome.stillRuns = true }
      if remains.isUnclear { outcome.isUnclear = true }
      // Only what was just read is removed: the number of an older record may be that of a new one.
      if remains.state == .gone, written.all.contains(record), !run.remove(pid: record.pid) {
        outcome.isUnclear = true
      }
    }
    if let programs = table.programs(ofHostAt: app) {
      let host = part == .others ? known.all.filter { $0.role == "host" }.map(\.pid) : []
      let mine = programs.filter { $0.account == getuid() && !$0.isStopTool }
      let left = mine.filter { !host.contains($0.pid) }
      if !left.isEmpty { outcome.stillRuns = true }
      outcome.elsewhere = Set(left.compactMap { HostCopy.folder(of: $0.path) }).subtracting([app])
        .sorted()
    } else {
      outcome.isUnclear = true
    }
    let last = run.records()
    if !last.isWhole || !outcome.stillRuns && !part.of(last).isEmpty { outcome.isUnclear = true }
    return outcome
  }

  /// launchd may need a moment for it.
  private func isUnloaded(_ label: String) async -> Bool? {
    for _ in 0..<10 {
      guard let isLoaded = await launchd.isLoaded(label) else { return nil }
      if !isLoaded { return true }
      try? await clock.sleep(seconds: Self.step)
    }
    return false
  }
}

extension RunningProgram {
  var isStopTool: Bool { path.hasSuffix("/xinu-stop") }
}
