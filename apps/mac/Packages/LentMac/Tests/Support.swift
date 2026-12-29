import CoreGraphics
import Foundation
import GuestCore
import HelperTestSupport
import MacCore
import Synchronization

@testable import LentMac

let notes = InsideProgram(id: "dev.example.notes", name: "Lake Notes", isRunning: true)
let other = InsideProgram(id: "dev.example.other", name: "Other", isRunning: true)
let passwords = InsideProgram(id: "com.apple.Passwords", name: "Passwords", isRunning: true)

/// The programs of a Mac with one window that a test plays.
final class FakeSystem: DeskSystem {
  struct Now {
    var front = notes
    var isSecret = false
    var canType = true
    var sights = 0
    var element = InsideElement(
      ref: 0, role: "AXButton", label: "Export", x: 100, y: 100, width: 80, height: 20)
    var launched: [String] = []
    var canLaunch = true
  }
  let now = Mutex(Now())

  func front() -> String? { now.withLock { $0.front.name } }
  func isSecret() -> Bool { now.withLock { $0.isSecret } }
  func running() -> [RunningProgram] { [] }
  func quit(_ programs: [RunningProgram]) -> Bool { true }
  func canType() -> Bool { now.withLock { $0.canType } }
  func type(_ letter: Character) {}
  func sight() throws(DeskFault) -> InsideSight {
    now.withLock { now in
      now.sights += 1
      return InsideSight(
        number: now.sights, app: now.front, window: "Month", elements: [now.element], isCut: false)
    }
  }
  func confirmation(sight: Int, ref: Int?) throws(DeskFault) -> InsideSight {
    let now = self.now.withLock { $0 }
    guard sight == now.sights, ref == nil || ref == now.element.ref else { throw .conflict }
    guard !now.isSecret else { throw .secret }
    return InsideSight(
      number: sight, app: now.front, window: "Month", elements: [now.element], isCut: false)
  }
  func aim(sight: Int, ref: Int) throws(DeskFault) -> InsideAim {
    let (count, element) = now.withLock { ($0.sights, $0.element) }
    guard sight == count, ref == 0 else { throw .conflict }
    return InsideAim(element: element, app: front(), window: "Month")
  }
  func under(x: Double, y: Double) throws(DeskFault) -> InsideAim {
    InsideAim(element: nil, app: front(), window: "Month")
  }
  func programs() -> [InsideProgram] { [notes, other, passwords] }
  func launch(_ id: String) throws(DeskFault) {
    let isOpen = now.withLock { now in
      now.launched.append(id)
      if now.canLaunch, let one = [notes, other, passwords].first(where: { $0.id == id }) {
        now.front = one
      }
      return now.canLaunch
    }
    if !isOpen { throw .failed }
  }
}

/// Whose each thing is: the one in front, unless a test says something else.
final class FakePlaces: LentPlaces {
  let system: FakeSystem
  let over = Mutex<String?>(nil)
  let keyboard = Mutex<String?>(nil)
  init(_ system: FakeSystem) { self.system = system }

  func owner(x: Double, y: Double) -> String? { over.withLock { $0 } ?? front() }
  func focus() -> String? { keyboard.withLock { $0 } }
  func front() -> String? { system.now.withLock { $0.front.id } }
}

@MainActor final class FakeScreen: LentScreen {
  let size = ScreenSize(width: 1440, height: 900)
  var isLocked = false
  var maySee = true
  var grey: CGFloat = 0.2
  var isBlank = false
  private(set) var isAwake = false
  private(set) var draws: [Loan.Sees] = []
  private var locked: (@MainActor () -> Void)?

  func draw(_ sees: Loan.Sees, never: NeverLent, longest: Int) async -> CGImage? {
    draws.append(sees)
    guard !isBlank else { return nil }
    let context = CGContext(
      data: nil, width: 64, height: 40, bitsPerComponent: 8, bytesPerRow: 0,
      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
    context?.setFillColor(gray: grey, alpha: 1)
    context?.fill(CGRect(x: 0, y: 0, width: 64, height: 40))
    return context?.makeImage()
  }
  func begin(locked: @escaping @MainActor () -> Void) { (isAwake, self.locked) = (true, locked) }
  func end() { (isAwake, locked) = (false, nil) }
  func locks() {
    isLocked = true
    locked?()
  }
}

@MainActor final class FakeInput: LentInput {
  var allows = true
  var isTouched = false
  private(set) var isOn = false
  private(set) var steps: [ScreenStep] = []
  private(set) var typed = ""
  /// Somebody comes after so many letters, and nobody but the watch knows it yet.
  var comesAfter: Int?
  private var touched: (@MainActor () -> Void)?

  func begin(touched: @escaping @MainActor () -> Void) -> Bool {
    guard allows else { return false }
    (isOn, isTouched, self.touched) = (true, false, touched)
    return true
  }
  func letGoOn() { isTouched = false }
  func take(_ step: ScreenStep) { steps.append(step) }
  func type(_ letter: Character) {
    typed.append(letter)
    if typed.count == comesAfter { isTouched = true }
  }
  func end() { (isOn, isTouched, touched) = (false, false, nil) }

  /// Somebody takes the mouse.
  func comes() {
    isTouched = true
    touched?()
  }
}

@MainActor final class LentLab {
  let system = FakeSystem()
  let places: FakePlaces
  let screen = FakeScreen()
  let input = FakeInput()
  let clock = TestClock()
  private(set) var words: [LentWord] = []
  private(set) var pictures: [ScreenPicture] = []
  var isWanted = true
  private(set) var desk: LentDesk!
  private var ticking: Task<Void, Never>?

  init() {
    places = FakePlaces(system)
    desk = LentDesk(
      .init(
        system: system, places: places, screen: screen, input: input,
        never: NeverLent(ours: ["dev.example.host"]), clock: clock),
      tell: { [weak self] in self?.words.append($0) },
      show: { [weak self] _, picture in
        self?.pictures.append(picture)
        return self?.isWanted ?? false
      })
    // The time goes on whenever somebody waits for it.
    ticking = Task { [clock] in
      while !Task.isCancelled {
        clock.advance(0.05)
        try? await Task.sleep(for: .milliseconds(1))
      }
    }
  }
  isolated deinit { ticking?.cancel() }

  static func loan(_ number: Int = 1, _ sees: Loan.Sees? = .program(notes)) -> Loan {
    Loan(number: number, sees: sees, folder: nil, bot: "Juno", work: "Export the month")
  }
  func lent(_ sees: Loan.Sees = .program(notes)) async throws {
    try await desk.begin(Self.loan(1, sees))
  }
  func click() -> BotAct {
    let sight = system.now.withLock { $0.sights }
    return BotAct(
      target: .element(.init(sight: sight, ref: 0, role: "AXButton", label: "Export")),
      doing: .click(.left, count: 1))
  }
  func eventually(_ holds: () -> Bool) async {
    while !holds(), !Task.isCancelled { try? await Task.sleep(for: .milliseconds(1)) }
  }
}

/// Why it was refused. Nil: it was not.
@MainActor func fault(_ work: @MainActor () async throws -> Void) async -> LentFault? {
  do {
    try await work()
    return nil
  } catch { return error as? LentFault }
}
