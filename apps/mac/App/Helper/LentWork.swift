import DaemonHost
import Foundation
import GuestCore
import HelperCore
import LentMac
import MacCore
import Observation
import XinuProtocol
import XinuSync

/// This Mac, lent to the bot of another one for a piece of work (R-730): one program or the screen, and commands in one folder.
/// The owner has said yes on that side. This side holds to what was named, shows it all the time, and ends it at one tap.
@MainActor @Observable final class LentWork {
  /// Off until it has run between two real Macs, as `LENT.open` in the daemon, and turned on with it.
  static let isOpen = false

  enum What: String, CaseIterable, Sendable { case desk, shell }

  /// What the owner has turned on at this Mac, kept over a new start of the app. Nothing is, before they do.
  struct Switches: Sendable {
    var isOn: @Sendable (What) -> Bool
    var set: @Sendable (What, Bool) -> Void

    private static func name(_ what: What) -> String { "Lends-\(what.rawValue)" }
    static let kept = Switches(
      isOn: { UserDefaults.standard.bool(forKey: name($0)) },
      set: { UserDefaults.standard.set($1, forKey: name($0)) })
  }
  /// The line above all windows, for as long as something is lent.
  @MainActor protocol Sign: AnyObject {
    func show(_ loan: Loan, of work: LentWork)
    func hide()
  }
  struct Folders: Sendable {
    let home: String
    /// Where Xinu Host keeps its own things.
    let closed: [String]
    /// For what a command throws away again.
    let scraps: URL
  }

  /// By the names under which that bot looks for them (`OPERATIONS` in `daemon/src/nodes/registry.ts`).
  nonisolated private static let desks: [String: HelperMethod] = [
    "desk_lend": .nodeDeskLend, "desk_end": .nodeDeskEnd, "desk_sight": .nodeDeskSight,
    "desk_programs": .nodeDeskPrograms, "desk_launch": .nodeDeskLaunch, "desk_act": .nodeDeskAct,
    "desk_look": .nodeDeskLook, "desk_unlook": .nodeDeskUnlook,
    "desk_freeze": .nodeDeskFreeze, "desk_input": .nodeDeskInput,
    "desk_release": .nodeDeskRelease,
  ]
  nonisolated private static let shells: [String: HelperMethod] = [
    "desk_lend": .nodeDeskLend, "desk_end": .nodeDeskEnd, "shell_start": .nodeShellStart,
    "shell_look": .nodeShellLook, "shell_stop": .nodeShellStop,
  ]
  nonisolated static func knows(_ method: HelperMethod) -> Bool {
    desks.values.contains(method) || shells.values.contains(method)
  }

  private(set) var isOn: [What: Bool]
  var loan: Loan? { desk.loan }
  var isHeld: Bool { desk.isHeld }

  @ObservationIgnored private let switches: Switches
  @ObservationIgnored private let folders: Folders
  @ObservationIgnored private let sign: any Sign
  @ObservationIgnored private let clock: any HostClock
  @ObservationIgnored private var line: HelperLine?
  @ObservationIgnored private var shell: LentShell?
  @ObservationIgnored private(set) var desk: LentDesk!

  init(
    _ parts: LentDesk.Parts, switches: Switches = .kept, folders: Folders, sign: any Sign,
    clock: any HostClock
  ) {
    self.switches = switches
    self.folders = folders
    self.sign = sign
    self.clock = clock
    isOn = Dictionary(uniqueKeysWithValues: What.allCases.map { ($0, switches.isOn($0)) })
    desk = LentDesk(
      parts, tell: { [weak self] in self?.says($0) },
      show: { [weak self] in await self?.shows($0, $1) ?? false })
  }

  func sets(_ what: What, _ isOn: Bool) {
    switches.set(what, isOn)
    self.isOn[what] = isOn
  }
  /// Whether macOS allows what a lent program needs.
  var isAllowed: Bool { desk.isAllowed }

  var can: [NodeNamespace] {
    let has = { (what: What) in self.isOn[what] == true }
    return [
      NodeNamespace(
        name: What.desk.rawValue, operations: Self.desks.keys.sorted(), switchOn: has(.desk),
        permission: isAllowed ? .ok : .missing),
      NodeNamespace(
        name: What.shell.rawValue, operations: Self.shells.keys.sorted(), switchOn: has(.shell),
        permission: .notNeeded),
    ]
  }

  // MARK: The line

  func began(_ line: HelperLine) { self.line = line }
  func ended() async {
    line = nil
    desk.end()
    await clear()?.end()
  }
  /// What lies beside the desk goes with it: the sign now, and the commands are handed back to be ended.
  private func clear() -> LentShell? {
    sign.hide()
    defer { shell = nil }
    return shell
  }

  /// One tap at this Mac.
  func ends() { desk.ends(.owner) }
  func letGoOn() { desk.letGoOn() }

  private func says(_ word: LentWord) {
    switch word {
    case .held(let number, let isHeld):
      line?.tell(.nodeDeskHeld, NodeLendHeld(lend: number, held: isHeld))
    case .over(let number, let why):
      line?.tell(.nodeDeskOver, NodeLendOver(lend: number, by: .init(rawValue: why.rawValue)))
      let old = clear()
      Task { await old?.end() }
    }
  }
  private func shows(_ number: Int, _ picture: ScreenPicture) async -> Bool {
    guard let line else { return false }
    var cursor: ComputerCursor?
    if let x = picture.x, let y = picture.y { cursor = ComputerCursor(x: x, y: y) }
    let frame = NodeLendFrame(
      lend: number, look: picture.look, data: picture.data.base64EncodedString(),
      app: picture.app, secure: picture.isSecret, cursor: cursor)
    guard let answer = try? await line.ask(.nodeDeskFrame, frame) else { return false }
    return (try? fromJSON(MacFrameAnswer.self, answer))?.wanted ?? false
  }

  // MARK: What that bot asks

  func answer(
    _ method: HelperMethod, _ params: JSONValue
  ) async -> Result<JSONValue, HelperRefusal> {
    do {
      return .success(try await done(method, params))
    } catch let why as LentFault {
      let why = HelperFailure(why)
      return .failure(.init(why.code, why.message))
    } catch let why as HelperFailure {
      return .failure(.init(why.code, why.message))
    } catch { return .failure(.init(.invalidArgument, "this Mac does not know what that is")) }
  }

  private func done(_ method: HelperMethod, _ params: JSONValue) async throws -> JSONValue {
    switch method {
    case .nodeDeskLend: return try jsonValue(try await lend(fromJSON(NodeLendParams.self, params)))
    case .nodeDeskEnd:
      let number = try fromJSON(NodeLendId.self, params).lend
      if loan?.number == number {
        desk.end(number)
        await clear()?.end()
      }
    case .nodeDeskSight:
      let p = try fromJSON(NodeLendGen.self, params)
      if let target = p.confirm {
        guard let sight = target.sight else { throw LentFault.desk(.invalid) }
        let form = try await desk.confirmation(
          p.lend, p.gen, sight: sight, ref: target.ref, x: target.x, y: target.y)
        return try jsonValue(VmSight(form))
      }
      return try jsonValue(VmSight(try await desk.sight(p.lend, p.gen)))
    case .nodeDeskPrograms:
      let p = try fromJSON(NodeLendGen.self, params)
      let all = try await desk.programs(p.lend, p.gen)
      return try jsonValue(VmPrograms(programs: all.map(VmProgram.init)))
    case .nodeDeskLaunch:
      let p = try fromJSON(NodeLendLaunch.self, params)
      try await desk.launch(p.lend, p.gen, p.program)
    case .nodeDeskAct:
      let p = try fromJSON(NodeLendAct.self, params)
      var act = BotAct(
        target: try p.target.map(BotAct.Target.init), doing: try .init(p.act),
        sight: p.target?.sight)
      if let approved = p.act.approved {
        act.approved = try InsideSight(approved)
        act.regionDigest = approved.regionDigest
      }
      act.until = p.act.until
      act.toRef = p.act.toRef
      let aim = try await desk.act(p.lend, p.gen, act)
      return try jsonValue(aim.map(VmAimed.init) ?? VmAimed(window: ""))
    case .nodeDeskLook:
      let p = try fromJSON(NodeLendLook.self, params)
      try desk.look(
        p.lend, ScreenLook(number: p.look, maxEdge: p.maxEdge, fps: p.fps, kbps: p.kbps))
    case .nodeDeskUnlook:
      let p = try fromJSON(NodeLendLookId.self, params)
      desk.unlook(p.lend, p.look)
    case .nodeDeskFreeze:
      let p = try fromJSON(NodeLendFreeze.self, params)
      try desk.freeze(p.lend, p.gen, p.frozen)
    case .nodeDeskInput:
      let p = try fromJSON(NodeLendInput.self, params)
      try await desk.touch(p.lend, try Touch(p.event))
    case .nodeDeskRelease: try desk.releases(try fromJSON(NodeLendId.self, params).lend)
    case .nodeShellStart:
      let p = try fromJSON(NodeJobStart.self, params)
      try await shell(p.lend).start(p.job, p.command, minutes: p.minutes)
    case .nodeShellLook:
      let p = try fromJSON(NodeJobLook.self, params)
      let piece = try await shell(p.lend).look(p.job, from: p.from, wait: Double(p.waitMs) / 1000)
      return try jsonValue(
        NodeJobPiece(
          text: piece.text, next: piece.next, bytes: piece.bytes,
          endedBy: piece.end.map { .init(rawValue: $0.rawValue) }, exitCode: piece.code))
    case .nodeShellStop:
      let p = try fromJSON(NodeJobId.self, params)
      try await shell(p.lend).stop(p.job)
    default: throw HelperFailure(.unsupported, "this Mac does not offer that")
    }
    return .object(["ok": .bool(true)])
  }

  private func shell(_ number: Int) throws -> LentShell {
    guard loan?.number == number, let shell else {
      throw HelperFailure(.conflict, "no folder of this Mac is lent now")
    }
    return shell
  }

  private func lend(_ p: NodeLendParams) async throws -> NodeLent {
    desk.end()
    await clear()?.end()
    let needs: [What] =
      (p.screen || p.app != nil ? [.desk] : []) + (p.folder == nil ? [] : [.shell])
    guard !needs.isEmpty, !(p.screen && p.app != nil) else {
      throw HelperFailure(.invalidArgument, "one program or the screen, a folder, or both")
    }
    guard needs.allSatisfy({ isOn[$0] == true }) else {
      throw HelperFailure(.policyBlocked, "it is turned off at that Mac")
    }
    let folder = try p.folder.map {
      try LentFolder($0, home: folders.home, closed: folders.closed)
    }
    var program: InsideProgram?
    if let named = p.app { program = try await desk.program(named) }
    let new = Loan(
      number: p.lend, sees: p.screen ? .screen : program.map(Loan.Sees.program),
      folder: folder?.path, bot: p.bot, work: p.work)
    sign.show(new, of: self)
    do {
      try await desk.begin(new)
    } catch {
      if desk.loan == nil { sign.hide() }
      throw error
    }
    if let folder {
      shell = LentShell(
        folder: folder, scraps: folders.scraps.appending(path: String(p.lend)), clock: clock)
    }
    let size = desk.size
    return NodeLent(
      width: Int(size.width.rounded()), height: Int(size.height.rounded()),
      app: program.map(VmProgram.init), folder: folder?.path)
  }
}

extension HelperFailure {
  init(_ why: LentFault) {
    switch why {
    case .held, .desk(.owner): self.init(.staleControl, "somebody is at that Mac")
    case .never: self.init(.policyBlocked, "this is not lent")
    case .locked: self.init(.hostLocked, "the screen of that Mac is locked")
    case .desk(.unsupported): self.init(.unsupported, "that Mac does not do this")
    case .desk(.conflict): self.init(.conflict, "that Mac cannot do this now")
    case .desk(.invalid): self.init(.invalidArgument, "that Mac does not know what that is")
    case .desk(.notFound): self.init(.notFound, "there is no such thing on that Mac")
    case .desk(.unknown): self.init(.outcomeUnknown, "the result of the step is not known")
    case .desk(.timeout): self.init(.timeout, "a program of that Mac did not answer in time")
    case .desk(.failed): self.init(.toolFailed, "that Mac could not do this")
    case .desk(.permission): self.init(.permissionMissing, "macOS does not allow it there")
    case .desk(.secret): self.init(.policyBlocked, "only the owner fills in this field")
    case .desk(.tooLarge): self.init(.tooLarge, "this is more than that Mac takes")
    }
  }
}
