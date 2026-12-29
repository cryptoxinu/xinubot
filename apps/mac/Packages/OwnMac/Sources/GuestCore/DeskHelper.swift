import Darwin
import Foundation
import MacCore
import Synchronization

/// A program that shows itself on the desktop.
public struct RunningProgram: Hashable, Sendable {
  public var process: Int32
  public var name: String

  public init(process: Int32, name: String) {
    self.process = process
    self.name = name
  }
}

/// The desktop that the helper stands in. Each call may take its time and is made from a thread that can wait.
public protocol DeskSystem: Sendable {
  /// The name of the program in front.
  func front() -> String?
  func isSecret() -> Bool
  /// The one in front first.
  func running() -> [RunningProgram]
  /// Asks them to end, as the owner would. False: one of them still runs, because it wants to know something first.
  func quit(_ programs: [RunningProgram]) -> Bool
  /// Whether anything can be typed at all.
  func canType() -> Bool
  func type(_ letter: Character)
  func sight() throws(DeskFault) -> InsideSight
  func confirmation(sight: Int, ref: Int?) throws(DeskFault) -> InsideSight
  func aim(sight: Int, ref: Int) throws(DeskFault) -> InsideAim
  func under(x: Double, y: Double) throws(DeskFault) -> InsideAim
  func programs() -> [InsideProgram]
  func launch(_ id: String) throws(DeskFault)
}

/// Which programs the owner opened while they had this Mac.
struct OwnerPrograms {
  private var atTake: [RunningProgram]?
  private var theirs: Set<RunningProgram> = []
  private var before: [RunningProgram]?

  mutating func taken(_ isTheirs: Bool, running: [RunningProgram]) {
    if isTheirs {
      guard atTake == nil else { return }
      (atTake, before) = (running, running)
    } else {
      theirs = Set(all(running) ?? [])
      atTake = nil
    }
  }

  /// Those that still run. Nil: this helper was not there when the owner began, so it cannot say.
  func all(_ running: [RunningProgram]) -> [RunningProgram]? {
    guard before != nil else { return nil }
    let old = atTake.map(Set.init)
    return running.filter { one in theirs.contains(one) || old.map { !$0.contains(one) } ?? false }
  }

  func note(running: [RunningProgram]) -> InsideSays {
    guard let before else { return .refused(.unsupported) }
    let names = { (all: [RunningProgram]) in all.prefix(100).map { String($0.name.prefix(200)) } }
    return .apps(before: names(before), after: names(running))
  }
}

/// What answers at `LinkPort.desk` (L60b, CHANGES 1372). It runs in the account of the desktop and does what only a program
/// inside can. Each connection first shows the value that the host gave to the helper of root, and ends with it.
public final class DeskHelper: Sendable {
  static let mostEnds = 16

  private struct State {
    var value: String?
    var ends: Set<Int32> = []
    var owner = OwnerPrograms()
  }

  private let system: any DeskSystem
  private let folder: DeskFolder
  private let state = Mutex(State())

  public init(system: any DeskSystem, folder: DeskFolder) {
    self.system = system
    self.folder = folder
  }

  /// Another value, or none. Every connection of the one before is over.
  public func take(_ value: String?) {
    state.withLock { state in
      guard value != state.value else { return }
      state.value = value
      for end in state.ends { shutdown(end, SHUT_RDWR) }
    }
  }

  /// A connection of the host, which it owns from now on.
  public func serve(_ end: Int32) {
    Thread.detachNewThread { [self] in
      Wire.quiet(end)
      let value = state.withLock { state -> String? in
        guard state.value != nil, state.ends.count < Self.mostEnds else { return nil }
        state.ends.insert(end)
        return state.value
      }
      if let value { answer(end, showing: value) }
      // Under the lock, so that `take` never shuts another one with the same number.
      state.withLock { state in
        state.ends.remove(end)
        close(end)
      }
    }
  }

  private func answer(_ end: Int32, showing value: String) {
    guard Self.write(InsideHello(desk: value), to: end) else { return }
    var lines = LineReading(end, longest: InsideSays.longest)
    var pass = Pass()
    while let line = lines.next(), let ask = try? JSONDecoder().decode(InsideAsk.self, from: line) {
      let says: InsideSays
      do throws(DeskFault) { says = try answer(ask, &pass, end) } catch { says = .refused(error) }
      guard Self.write(says, to: end) else { return }
    }
  }

  /// The file of one connection. It goes with it.
  private struct Pass {
    var reading: DeskReading?
    var laying: DeskLaying?
  }

  private func answer(_ ask: InsideAsk, _ pass: inout Pass, _ end: Int32) throws(DeskFault)
    -> InsideSays
  {
    switch ask {
    case .work: throw .invalid
    case .front:
      return .front(app: system.front().map { String($0.prefix(200)) }, isSecret: system.isSecret())
    case .taken(let isTheirs):
      let running = system.running()
      state.withLock { $0.owner.taken(isTheirs, running: running) }
      return .done
    case .left:
      let running = system.running()
      let theirs = state.withLock { $0.owner.all(running) }
      return .left(isSecret: system.isSecret(), hasOwnerApps: theirs.map { !$0.isEmpty })
    case .note:
      let running = system.running()
      return state.withLock { $0.owner.note(running: running) }
    case .closeOwnerItems:
      let running = system.running()
      guard let theirs = state.withLock({ $0.owner.all(running) }) else { throw .unsupported }
      guard theirs.isEmpty || system.quit(theirs) else { throw .conflict }
      return .done
    case .type(let text): return try type(text, end)
    case .confirm(let sight, let ref):
      return .sight(try system.confirmation(sight: sight, ref: ref))
    case .check(let act):
      guard let approved = act.approved else { throw .invalid }
      let ref: Int?
      switch act.target {
      case .element(let item): ref = item.ref
      case .point: ref = nil
      case nil: throw .invalid
      }
      let live = try system.confirmation(sight: approved.number, ref: ref)
      guard approved.matches(live) else { throw .conflict }
      let aim: InsideAim
      switch act.target {
      case .element(let item):
        if case .keys = act.doing {
          aim = try system.aim(sight: item.sight, ref: item.ref)
          guard aim.element?.states.contains(.focused) == true else { throw .conflict }
        } else {
          aim = try mouse(sight: item.sight, ref: item.ref)
        }
        guard let now = aim.element, now.ref == item.ref, now.label == item.label,
          now.role == item.role,
          !now.states.contains(.secret), !now.states.contains(.disabled)
        else { throw .conflict }
      case .point(let x, let y):
        aim = try system.under(x: x, y: y)
        guard aim.element == nil, act.regionDigest != nil else { throw .conflict }
      case nil: throw .invalid
      }
      guard !system.isSecret(), aim.window == live.window, aim.app == live.app?.name else {
        throw .conflict
      }
      return .checked(live, aim)
    case .write(let text, let until, let field):
      guard system.canType(), text.utf16.count <= 512,
        !text.unicodeScalars.contains(where: { $0.properties.generalCategory == .control })
      else { throw .invalid }
      var count = 0
      for letter in text {
        if count.isMultiple(of: 32) {
          guard Self.isOpen(end), Int(Date.now.timeIntervalSince1970 * 1000) < until else { break }
          guard let field, let hit = try? system.aim(sight: field.sight, ref: field.ref),
            let now = hit.element, now.ref == field.ref, now.role == field.role,
            now.label == field.label,
            now.states.contains(.editable), now.states.contains(.focused),
            !now.states.contains(.secret), !now.states.contains(.disabled)
          else { break }
        }
        guard Self.isOpen(end), Int(Date.now.timeIntervalSince1970 * 1000) < until,
          !system.isSecret()
        else { break }
        system.type(letter)
        count += 1
      }
      return .written(count)
    case .files: return .files(try folder.list())
    case .open(let name):
      guard pass.reading == nil, pass.laying == nil else { throw .invalid }
      pass.reading = try folder.read(name)
      return .done
    case .next:
      guard let reading = pass.reading else { throw .invalid }
      return try reading.next()
    case .lay(let name, let bytes, let sha256):
      guard pass.reading == nil, pass.laying == nil else { throw .invalid }
      pass.laying = try folder.lay(name, bytes: bytes, sha256: sha256)
      return .done
    case .piece(let data, let isLast):
      guard let laying = pass.laying else { throw .invalid }
      do throws(DeskFault) { try laying.take(data, isLast: isLast) } catch {
        pass.laying = nil
        throw error
      }
      if isLast { pass.laying = nil }
      return .done
    case .sight: return .sight(try system.sight())
    case .aim(let sight, let ref): return .aimed(try mouse(sight: sight, ref: ref))
    case .focus(let sight, let ref): return .aimed(try system.aim(sight: sight, ref: ref))
    case .under(let x, let y): return .aimed(try system.under(x: x, y: y))
    case .programs: return .programs(Array(system.programs().prefix(InsideSight.mostPrograms)))
    case .launch(let id):
      try system.launch(id)
      return .done
    }
  }

  private func mouse(sight: Int, ref: Int) throws(DeskFault) -> InsideAim {
    let aim = try system.aim(sight: sight, ref: ref)
    guard let item = aim.element, item.ref == ref else { throw .conflict }
    let hit = try system.under(x: item.x + item.width / 2, y: item.y + item.height / 2)
    guard let actual = hit.element, actual.ref == item.ref, actual.role == item.role,
      actual.label == item.label,
      actual.x == item.x, actual.y == item.y, actual.width == item.width,
      actual.height == item.height,
      hit.app == aim.app, hit.window == aim.window
    else { throw .conflict }
    return hit
  }

  /// All of it can be typed, or none of it is. Whoever took their hands away has ended the connection, and then not one
  /// letter more goes in.
  private func type(_ text: String, _ end: Int32) throws(DeskFault) -> InsideSays {
    let canBeTyped = text.unicodeScalars.allSatisfy {
      $0.properties.generalCategory != .control || ["\n", "\r", "\t"].contains($0)
    }
    guard canBeTyped, system.canType() else { throw .unsupported }
    for letter in text {
      guard Self.isOpen(end) else { throw .conflict }
      system.type(letter)
    }
    return .done
  }

  private static func isOpen(_ end: Int32) -> Bool {
    var one: UInt8 = 0
    let got = recv(end, &one, 1, MSG_PEEK | MSG_DONTWAIT)
    return got > 0 || (got < 0 && (errno == EAGAIN || errno == EINTR))
  }

  private static func write(_ one: some Encodable, to end: Int32) -> Bool {
    guard let line = try? JSONEncoder().encode(one) else { return false }
    return Wire.send(line + [10], to: end)
  }
}

/// The lines of a connection, for a thread that waits for them.
struct LineReading {
  private let end: Int32
  private let longest: Int
  private var rest = Data()

  init(_ end: Int32, longest: Int) {
    self.end = end
    self.longest = longest
  }

  /// Nil: it has ended, or a line is too long.
  mutating func next() -> Data? {
    var chunk = [UInt8](repeating: 0, count: 64 * 1024)
    var looked = 0
    while true {
      if let stop = rest.dropFirst(looked).firstIndex(of: 10) {
        let line = Data(rest[..<stop])
        rest = Data(rest[(stop + 1)...])
        return line
      }
      looked = rest.count
      guard rest.count <= longest else { return nil }
      let got = read(end, &chunk, chunk.count)
      if got < 0 && errno == EINTR { continue }
      guard got > 0 else { return nil }
      rest.append(contentsOf: chunk[..<got])
    }
  }
}
