import Foundation
import HelperCore
import MacCore
import XinuProtocol

/// The work of bots in the second account of their Mac, between the daemon and `xinu-vm` (L60c). What a program there says
/// goes on as bytes: nothing here reads it.
extension MachineKeeper {
  /// What a name in a line may hold.
  static let mostWords = 256 * 1024
  /// No daemon of ours asks for longer without itself.
  static let longestHold = 900

  func atWork(_ method: HelperMethod, _ params: JSONValue) async throws -> JSONValue {
    switch method {
    case .vmHold:
      let p = try fromJSON(VmHoldParams.self, params)
      try keepAlone(p.attempt, for: p.seconds)
    case .vmWorkBegin:
      let p = try fromJSON(VmWorkBeginParams.self, params)
      guard
        case .work(.ready(let isClosed, let jobs)) = try await ask(
          .work(.begin(jobs: p.jobs, projects: p.projects)), p.attempt)
      else { throw Self.odd }
      return try jsonValue(VmWorkReady(closed: isClosed, jobs: jobs))
    case .vmJobStart:
      let p = try fromJSON(VmJobStartParams.self, params)
      guard !p.argv.isEmpty, p.argv.reduce(0, { $0 + $1.utf8.count }) <= Self.mostWords else {
        throw HelperFailure(.invalidArgument, "this is no program with its words")
      }
      // One that this build does not know has rules of its own that nobody here would keep.
      if case .unknown = p.agent { throw HelperFailure(.unsupported, "this agent is not known") }
      let order = WorkOrder(
        job: p.job, project: p.project, argv: p.argv,
        way: p.way.map { ProxyCredential(username: $0.username, password: $0.password) },
        talks: p.talks ?? false, agent: p.agent?.rawValue, seconds: p.seconds,
        diskBytes: p.diskBytes)
      try await ask(.work(.start(order)), p.attempt)
    case .vmJobLook:
      let p = try fromJSON(VmJobLookParams.self, params)
      guard
        case .work(.seen(let seen)) = try await ask(
          .work(.look(job: p.job, from: p.from, most: p.most)), p.attempt)
      else { throw Self.odd }
      return try jsonValue(VmJobSeen(seen))
    case .vmJobSay:
      let p = try fromJSON(VmJobSayParams.self, params)
      guard let data = Data(base64Encoded: p.data), data.count <= InsideSays.largestPiece else {
        throw HelperFailure(.invalidArgument, "this is no piece of its input")
      }
      try await ask(.work(.say(job: p.job, data: data, isLast: p.last ?? false)), p.attempt)
    case .vmJobEnd:
      let p = try fromJSON(VmJobParams.self, params)
      try await ask(.work(.end(job: p.job)), p.attempt)
    case .vmWorkList:
      let p = try fromJSON(VmWorkListParams.self, params)
      guard case .files(let all) = try await ask(.work(.files(project: p.project)), p.attempt)
      else { throw Self.odd }
      return try jsonValue(VmFiles(entries: all.map(VmFileEntry.init)))
    case .vmWorkGet:
      let p = try fromJSON(VmWorkGetParams.self, params)
      let hand = try HandFile(new: p.hand, in: parts.data, folder: HandFile.workFolder)
      let whole = try await fetch(
        hand, first: .work(.open(project: p.project, name: p.name)), most: p.most, by: .work,
        p.attempt)
      return try jsonValue(whole)
    case .vmWorkPut:
      let p = try fromJSON(VmWorkPutParams.self, params)
      let hand = try HandFile(of: p.hand, in: parts.data, folder: HandFile.workFolder)
      let first = WorkAsk.lay(
        project: p.project, name: p.name, bytes: p.bytes, sha256: p.sha256,
        isProgram: p.program ?? false)
      try await lay(
        hand, first: .work(first), bytes: p.bytes, sha256: p.sha256, by: .work, p.attempt)
    default: throw HelperFailure(.unsupported, "\(method.rawValue) is not in this build")
    }
    return .object(["ok": .bool(true)])
  }

  private static let odd = HelperFailure(.toolFailed, "this Mac said something else")

  /// Work goes on in the guest while no daemon is there: after an update of it and after a crash. The guest has no way out
  /// then, as the proxy is the daemon's.
  private func keepAlone(_ attempt: Int, for seconds: Int) throws {
    guard let run, run.attempt == attempt, !run.mayEnd, run.making == nil else {
      throw HelperFailure(.notFound, "this Mac does not run")
    }
    self.run?.aloneFor = min(max(0, seconds), Self.longestHold)
  }
}

extension VmJobSeen {
  fileprivate init(_ seen: WorkSeen) {
    self.init(
      state: State(rawValue: seen.state.rawValue),
      endedBy: seen.end.map { EndedBy(rawValue: $0.rawValue) }, exitCode: seen.exitCode,
      left: seen.left, bytes: seen.bytes,
      data: seen.piece.isEmpty ? nil : seen.piece.base64EncodedString())
  }
}
