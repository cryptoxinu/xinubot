import Foundation
import HelperCore
import MacCore
import XinuProtocol

/// The bot's hands in its own Mac (L29 and L60b, R-681), between the daemon and `xinu-vm`. The daemon has judged what is
/// done. That it is done to the very thing that was judged, and never while the owner has this Mac, `xinu-vm` sees to.
extension MachineKeeper {
  func atHands(_ method: HelperMethod, _ params: JSONValue) async throws -> JSONValue {
    let strange = HelperFailure(.toolFailed, "this Mac said something else")
    switch method {
    case .vmSight:
      let p = try fromJSON(VmBot.self, params)
      let request: BotAsk
      if let target = p.confirm, let number = target.sight {
        request = .confirm(sight: number, ref: target.ref, x: target.x, y: target.y)
      } else {
        request = .sight
      }
      guard case .sight(let sight) = try await ask(.bot(gen: p.gen, ask: request), p.attempt) else {
        throw strange
      }
      return try jsonValue(VmSight(sight))
    case .vmPrograms:
      let p = try fromJSON(VmBot.self, params)
      guard case .programs(let all) = try await ask(.bot(gen: p.gen, ask: .programs), p.attempt)
      else { throw strange }
      return try jsonValue(VmPrograms(programs: all.map(VmProgram.init)))
    case .vmLaunch:
      let p = try fromJSON(VmLaunchParams.self, params)
      try await ask(.bot(gen: p.gen, ask: .launch(id: p.program)), p.attempt)
      return .object(["ok": .bool(true)])
    case .vmAct:
      let p = try fromJSON(VmActParams.self, params)
      var act = BotAct(
        target: try p.target.map(BotAct.Target.init), doing: try .init(p.act),
        sight: p.target?.sight)
      if let approved = p.act.approved {
        act.approved = try InsideSight(approved)
        act.regionDigest = approved.regionDigest
      }
      act.toRef = p.act.toRef
      let latest = parts.clock.millis() + 8000
      act.until = min(latest, p.act.until ?? latest)
      switch try await ask(.bot(gen: p.gen, ask: .act(act)), p.attempt) {
      case .written(let count): return try jsonValue(VmAimed(typed: count, window: ""))
      case .aimed(let aim): return try jsonValue(VmAimed(aim))
      case .done: return try jsonValue(VmAimed(window: ""))
      default: throw strange
      }
    default: throw HelperFailure(.unsupported, "\(method.rawValue) is not in this build")
    }
  }
}

private let unknownAct = HelperFailure(.invalidArgument, "this Mac does not know this step")

extension BotAct.Target {
  public init(_ given: VmTarget) throws {
    if let sight = given.sight, let ref = given.ref, let role = given.role, let label = given.label
    {
      self = .element(BotAct.Named(sight: sight, ref: ref, role: role, label: label))
    } else if let x = given.x, let y = given.y {
      self = .point(x: x, y: y)
    } else {
      throw unknownAct
    }
  }
}

extension BotAct.Doing {
  public init(_ given: VmDoing) throws {
    switch given.kind.rawValue {
    case "click":
      let button = Touch.Button(rawValue: given.button?.rawValue ?? Touch.Button.left.rawValue)
      guard let button else { throw unknownAct }
      self = .click(button, count: given.count ?? 1)
    case "hover": self = .hover
    case "scroll": self = .scroll(dx: given.dx ?? 0, dy: given.dy ?? 0)
    case "drag":
      guard let x = given.toX, let y = given.toY else { throw unknownAct }
      self = .drag(toX: x, toY: y)
    case "text":
      guard let text = given.text else { throw unknownAct }
      self = .text(text, replaces: given.replace ?? false)
    case "keys":
      guard let keys = given.keys else { throw unknownAct }
      self = .keys(keys)
    default: throw unknownAct
    }
  }
}

extension VmProgram {
  public init(_ one: InsideProgram) {
    self.init(id: one.id, name: one.name, running: one.isRunning)
  }
}

extension VmElement {
  fileprivate init(_ one: InsideElement) {
    self.init(
      ref: one.ref, role: one.role, label: one.label, value: one.value,
      states: one.states.map(\.rawValue), depth: one.depth, x: one.x, y: one.y,
      width: one.width, height: one.height)
  }
}

extension VmSight {
  public init(_ sight: InsideSight) {
    self.init(
      number: sight.number, app: sight.app.map(VmProgram.init), window: sight.window,
      elements: sight.elements.map(VmElement.init), regionDigest: sight.regionDigest,
      picture: sight.picture?.base64EncodedString(),
      cut: sight.isCut)
  }
}

extension VmAimed {
  public init(_ aim: InsideAim) {
    self.init(element: aim.element.map(VmElement.init), window: aim.window)
  }
}

extension InsideSight {
  fileprivate init(_ approved: VmSight) throws {
    guard let app = approved.app, approved.picture == nil else { throw unknownAct }
    let fields = try approved.elements.map { e in
      let states = e.states.compactMap(InsideElement.State.init(rawValue:))
      guard states.count == e.states.count else { throw unknownAct }
      return InsideElement(
        ref: e.ref, role: e.role, label: e.label, value: e.value, states: states, depth: e.depth,
        x: e.x, y: e.y, width: e.width, height: e.height)
    }
    self.init(
      number: approved.number,
      app: InsideProgram(id: app.id, name: app.name, isRunning: app.running),
      window: approved.window, elements: fields, isCut: approved.cut)
  }
}
