import Darwin
import Foundation
import HostLine
import MacCore

/// The way of `xinu-vm` to the helper in the guest's second account (L60c). Each ask has a connection of its own, on which
/// that helper shows its value before anything is written.
@MainActor final class GuestWork {
  /// Less than the ten seconds of the daemon's call.
  static let within: Double = 8
  static let mostFiles = 2
  static let again: Double = 0.25

  private let machine: any GuestMachine
  private let clock: any HostClock
  private var value: String?
  private var isFrozen = false
  private var files: [Int: InsideLine] = [:]
  private var asked: [UUID: InsideLine] = [:]
  /// A connection that was begun before one of these is not used after it.
  private var turns = 0
  private var telling: Task<Void, Never>?

  init(machine: any GuestMachine, clock: any HostClock) {
    self.machine = machine
    self.clock = clock
  }

  /// The helper of root has said that the one of that account shows this now. Nil: nobody does.
  func trust(_ value: String?) {
    guard value != self.value else { return }
    drop()
    self.value = value
    // Whoever is new there has not heard it yet, and one that rested may have missed the last word.
    tell()
  }

  /// The processors are about to stand still, or the guest ends. The programs in it stay as they are.
  func rest() { trust(nil) }

  /// The owner has control, or gives it back.
  func freeze(_ isFrozen: Bool) {
    guard isFrozen != self.isFrozen else { return }
    self.isFrozen = isFrozen
    if isFrozen { dropFiles() }
    tell()
  }

  /// One after the other, and each says how it is by then.
  private func tell() {
    telling = Task { [before = telling] in
      await before?.value
      if value != nil { _ = await ask(.freeze(isFrozen)) }
    }
  }

  func take(_ ask: DeskAsk, _ done: @escaping @MainActor (DeskAnswer) -> Void) {
    switch ask {
    case .work(let ask):
      // To look and to end goes at any time.
      switch ask {
      case .begin, .start, .say, .open, .lay:
        guard !isFrozen else { return done(.refused(.owner)) }
      default: break
      }
      Task { done(await self.ask(ask)) }
    case .workFile(let number, let ask): Task { done(await file(number, ask)) }
    case .dropWorkFile(let number):
      files.removeValue(forKey: number)?.close(.conflict)
      done(.done)
    default: done(.refused(.unsupported))
    }
  }

  private func ask(_ ask: WorkAsk) async -> DeskAnswer {
    let until = clock.millis() + Int(Self.within * 1000)
    guard let line = await connect(until: until) else { return .refused(.unsupported) }
    let id = UUID()
    asked[id] = line
    defer {
      asked[id] = nil
      line.close(.conflict)
    }
    return Self.answer(await line.ask(.work(ask), within: seconds(until: until)))
  }

  private func file(_ number: Int, _ ask: InsideAsk) async -> DeskAnswer {
    guard !isFrozen else { return .refused(.owner) }
    let line: InsideLine
    switch ask {
    case .work(.open), .work(.lay):
      let turn = turns
      guard files[number] == nil, files.count < Self.mostFiles else { return .refused(.conflict) }
      let made = await connect(until: clock.millis() + Int(Self.within * 1000))
      guard let made else { return .refused(.unsupported) }
      guard turn == turns, files[number] == nil, files.count < Self.mostFiles, !isFrozen else {
        made.close(.conflict)
        return .refused(.conflict)
      }
      files[number] = made
      line = made
    case .next, .piece:
      guard let open = files[number] else { return .refused(.conflict) }
      line = open
    default: return .refused(.unsupported)
    }
    let says = await line.ask(ask, within: Self.within)
    var isOver = false
    switch (ask, says) {
    case (_, .refused), (_, .piece(_, isLast: true)), (.piece(_, isLast: true), _): isOver = true
    default: break
    }
    if isOver {
      if files[number] === line { files[number] = nil }
      line.close(.conflict)
    }
    return Self.answer(says)
  }

  private func seconds(until: Int) -> Double { Double(until - clock.millis()) / 1000 }

  private func connect(until: Int) async -> InsideLine? {
    // After a start and a wake the helper of that account needs a moment more than the desktop.
    while value == nil, clock.millis() < until {
      guard (try? await clock.sleep(seconds: Self.again)) != nil else { return nil }
    }
    guard let value else { return nil }
    let turn = turns
    let end = await machine.reach(LinkPort.work, within: seconds(until: until), clock)
    guard let end else { return nil }
    guard turn == turns else {
      Darwin.close(end)
      return nil
    }
    return InsideLine(end, shows: value, clock: clock, until: until)
  }

  private func dropFiles() {
    for line in files.values { line.close(.conflict) }
    files = [:]
  }
  private func drop() {
    turns += 1
    dropFiles()
    for line in asked.values { line.close(.conflict) }
    asked = [:]
  }

  private static func answer(_ says: InsideSays) -> DeskAnswer {
    if case .refused(let why) = says { .refused(why) } else { .says(says) }
  }
}

extension GuestMachine {
  /// The framework gives no time by which a connection stands or fails, so one that comes too late is closed here.
  func reach(_ port: UInt32, within seconds: Double, _ clock: any HostClock) async -> Int32? {
    await withCheckedContinuation { one in
      let first = First(one)
      let limit = Task {
        guard (try? await clock.sleep(seconds: seconds)) != nil else { return }
        _ = first.give(nil)
      }
      Task {
        let end = await call(port: port)
        limit.cancel()
        if !first.give(end), let end { Darwin.close(end) }
      }
    }
  }
}
