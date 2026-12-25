import Darwin
import Foundation
import HelperCore

/// What `xinu-stop` does and says. An installation belongs to one account, and only that one can end it.
public struct StopCommand: Sendable {
  public struct Answer: Sendable, Equatable {
    /// 0 only when everything of this account was seen to have ended.
    public var code: Int32
    /// What was stopped. Empty when that is not certain.
    public var done = ""
    /// What went wrong or goes on. The command line client shows it also after a success.
    public var warning = ""
  }

  private let run: RunFolder
  private let labels: [String]
  private let app: String
  private let launchd: any Launchd
  private let table: any ProcessTable
  private let clock: any HostClock
  private let name: @Sendable (UInt32) -> String
  private let label: @Sendable (String) -> String?

  public init(
    run: RunFolder, labels: [String], app: String, launchd: any Launchd, table: any ProcessTable,
    clock: any HostClock, name: @escaping @Sendable (UInt32) -> String = accountName
  ) {
    self.init(
      run: run, labels: labels, app: app, launchd: launchd, table: table, clock: clock, name: name,
      label: HostCopy.label)
  }

  /// `label` gives the job of the copy of Xinu Host in a folder.
  init(
    run: RunFolder, labels: [String], app: String, launchd: any Launchd, table: any ProcessTable,
    clock: any HostClock, name: @escaping @Sendable (UInt32) -> String,
    label: @escaping @Sendable (String) -> String?
  ) {
    self.run = run
    self.labels = labels
    self.app = app
    self.launchd = launchd
    self.table = table
    self.clock = clock
    self.name = name
    self.label = label
  }

  public func callAsFunction(after orderlyEnd: (@Sendable () async -> Void)? = nil) async -> Answer
  {
    // Nil when the list of processes could not be read. The Stop then goes on, and its outcome says so.
    let programs = table.programs(ofHostAt: app)?.filter { !$0.isStopTool }
    let others = Set((programs ?? []).map(\.account)).subtracting([getuid()]).sorted().map(name)
    let elsewhere = others.formatted(.list(type: .and).locale(.init(identifier: "en_GB")))
    let labels = labels + jobs(of: programs ?? [])
    if let programs, !others.isEmpty, await !isHere(programs, labels) {
      return Answer(
        code: 1,
        warning:
          "Nothing was stopped. Xinu Bot runs in the account \(elsewhere) of this Mac, not in "
          + "\(name(getuid())). Run this command there.")
    }
    let outcome = await StopCore(
      run: run, labels: labels, app: app, launchd: launchd, table: table, clock: clock
    ).stop(after: orderlyEnd)
    let goesOn =
      others.isEmpty ? "" : "The Xinu Bot of the account \(elsewhere) of this Mac goes on."
    guard outcome.isStopped else {
      return Answer(
        code: 1, warning: goesOn.isEmpty ? outcome.sentence : "\(outcome.sentence) \(goesOn)")
    }
    return Answer(
      code: 0,
      done: "Stopped in the account \(name(getuid())). Nothing starts at login until you open "
        + "Xinu Host there and start it.", warning: goesOn)
  }

  /// The jobs that would start the copies again that run from another folder. Only a copy that was written down as ours
  /// can name one.
  private func jobs(of programs: [RunningProgram]) -> [String] {
    let recorded = Set(run.records().all.flatMap { table.remains(of: $0).ours })
    let folders = programs.filter { recorded.contains($0.pid) }.compactMap {
      HostCopy.folder(of: $0.path)
    }
    let theirs = Set(folders).subtracting([app]).compactMap(label)
    return Set(theirs).subtracting(labels).sorted()
  }

  /// Something of this account is alive, or that could not be ruled out. An old data folder alone says nothing.
  private func isHere(_ programs: [RunningProgram], _ labels: [String]) async -> Bool {
    if programs.contains(where: { $0.account == getuid() }) { return true }
    let records = run.records()
    if !records.isWhole || records.all.contains(where: { table.remains(of: $0).state != .gone }) {
      return true
    }
    for label in labels where await launchd.isLoaded(label) != false { return true }
    return false
  }
}

/// The name of an account of this Mac, or its number.
@Sendable public func accountName(_ id: UInt32) -> String {
  guard let entry = getpwuid(id), let name = entry.pointee.pw_name else { return String(id) }
  return shownName(String(cString: name))
}
