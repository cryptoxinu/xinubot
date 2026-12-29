import CoreGraphics
import CryptoKit
import Foundation
import GuestCore
import HostLine
import MacCore
import Observation

/// One program or the screen of this Mac, lent for one piece of work (R-730). Whoever is at this Mac wins at once: nothing of
/// the bot goes in from the first touch on until they let it. What is lent, and what is not, this Mac judges by itself.
@MainActor @Observable public final class LentDesk {
  static let lookEvery = 0.05
  static let slowest = 0.05
  /// The largest picture that the daemon takes.
  static let largestPicture = 2 * 1024 * 1024
  static let qualities = [0.6, 0.3, 0.1]
  /// So long without one picture, and something is wrong with it: the owner has taken back the permission, perhaps.
  static let stuckAfter = 10_000
  /// Between two touches of a bot, as a hand would make them. Two clicks within it are a double click.
  static let touchPause = 0.03
  /// After so many letters the program gets a moment to take them.
  static let lettersAtOnce = 8
  static let letterPause = 0.01

  public struct Parts {
    let system: any DeskSystem
    let places: any LentPlaces
    let screen: any LentScreen
    let input: any LentInput
    let never: NeverLent
    let clock: any HostClock

    public init(
      system: any DeskSystem, places: any LentPlaces, screen: any LentScreen,
      input: any LentInput, never: NeverLent, clock: any HostClock
    ) {
      self.system = system
      self.places = places
      self.screen = screen
      self.input = input
      self.never = never
      self.clock = clock
    }
  }
  private struct Capture {
    var want: ScreenLook
    var isForced = true
    var isOnItsWay = false
    var due = 0
    var last: Data?
    var stuckSince: Int?
  }

  public private(set) var loan: Loan?
  /// Somebody is at this Mac, and the bot stands still.
  public private(set) var isHeld = false

  @ObservationIgnored private let parts: Parts
  @ObservationIgnored private let tell: @MainActor (LentWord) -> Void
  /// Returns when the picture has arrived. False: nobody looks any more.
  @ObservationIgnored private let show: @MainActor (Int, ScreenPicture) async -> Bool
  @ObservationIgnored private var captures: [Int: Capture] = [:]
  @ObservationIgnored private var watching: Task<Void, Never>?
  @ObservationIgnored private var hands = Hands()
  @ObservationIgnored private var line: Task<Void, Never>?
  /// Counts what ends all that is under way.
  @ObservationIgnored private var cuts = 0
  @ObservationIgnored private var lastSight: InsideSight?
  @ObservationIgnored private var gen = 0
  @ObservationIgnored private var isFrozen = false
  /// What asks other programs, one after the other.
  @ObservationIgnored private let asking = DispatchQueue(label: "xinu.lent")

  public init(
    _ parts: Parts, tell: @escaping @MainActor (LentWord) -> Void,
    show: @escaping @MainActor (Int, ScreenPicture) async -> Bool
  ) {
    self.parts = parts
    self.tell = tell
    self.show = show
  }

  public var size: ScreenSize { parts.screen.size }
  /// Whether macOS allows what a loan of the desktop needs.
  public var isAllowed: Bool { parts.screen.maySee && parts.system.canType() }

  // MARK: The loan

  /// The program that is meant, by its id or by its name.
  public func program(_ named: String) async throws(LentFault) -> InsideProgram {
    let all = try await ask { system throws(DeskFault) in system.programs() }
    let isSame = { (one: String) in
      one.compare(named, options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive])
        == .orderedSame
    }
    guard let found = all.first(where: { isSame($0.id) }) ?? all.first(where: { isSame($0.name) })
    else { throw .desk(.notFound) }
    guard !parts.never.contains(found.id) else { throw .never }
    return found
  }

  /// Whatever was lent before is over by then.
  public func begin(_ new: Loan) async throws(LentFault) {
    close()
    guard !parts.screen.isLocked else { throw .locked }
    if new.sees != nil {
      guard isAllowed, parts.input.begin(touched: { [weak self] in self?.touched() }) else {
        throw .desk(.permission)
      }
    }
    loan = new
    parts.screen.begin(locked: { [weak self] in self?.ends(.locked) })
    guard case .program(let one) = new.sees else { return }
    do throws(LentFault) {
      try await ask { system throws(DeskFault) in try system.launch(one.id) }
    } catch {
      if loan == new { close() }
      throw error
    }
    guard loan == new else { throw .desk(.conflict) }
  }

  /// The bot gives it back, or the line is gone.
  public func end(_ number: Int? = nil) {
    if number == nil || loan?.number == number { close() }
  }
  /// It ends here, and whoever it was lent to hears why.
  public func ends(_ why: LoanEnd) {
    guard let number = loan?.number else { return }
    close()
    tell(.over(number, why))
  }

  private func close() {
    guard loan != nil else { return }
    release()
    parts.input.end()
    parts.screen.end()
    watching?.cancel()
    watching = nil
    captures = [:]
    (loan, isHeld, isFrozen, gen) = (nil, false, false, 0)
  }

  // MARK: Whoever is at this Mac

  private func touched() {
    guard let number = loan?.number, !isHeld else { return }
    isHeld = true
    release()
    tell(.held(number, true))
  }
  /// They let the bot go on.
  public func letGoOn() {
    guard let number = loan?.number, isHeld else { return }
    parts.input.letGoOn()
    isHeld = false
    tell(.held(number, false))
  }

  /// The loan with this number, and what of the desktop is lent.
  private func lent(_ number: Int) throws(LentFault) -> Loan.Sees {
    guard let loan, loan.number == number, let sees = loan.sees else { throw .desk(.conflict) }
    return sees
  }
  /// Nothing begins while somebody is here, or while the owner has this Mac in the view.
  private func isBots(_ number: Int, _ gen: Int) throws(LentFault) -> Loan.Sees {
    let sees = try lent(number)
    // The watch knows it a moment before this class does.
    if parts.input.isTouched { touched() }
    guard !isHeld else { throw .held }
    guard !isFrozen, gen >= self.gen else { throw .desk(.conflict) }
    return sees
  }
  private func whileItsOwn<T: Sendable>(
    _ number: Int, _ gen: Int, _ work: @MainActor (Loan.Sees) async throws(LentFault) -> T
  ) async throws(LentFault) -> T {
    let sees = try isBots(number, gen)
    let cut = cuts
    let value: T
    do throws(LentFault) { value = try await work(sees) } catch {
      _ = try isBots(number, gen)
      throw error
    }
    _ = try isBots(number, gen)
    guard cut == cuts else { throw .desk(.conflict) }
    return value
  }

  // MARK: What a bot reads

  public func sight(_ number: Int, _ gen: Int) async throws(LentFault) -> InsideSight {
    let seen = try await whileItsOwn(number, gen) { sees async throws(LentFault) in
      try await comesForward(sees)
      let sight = try await ask { system throws(DeskFault) in try system.sight() }
      // Another one may have come to the front while it was read.
      guard parts.never.allows(sight.app?.id, in: sees) else { throw .never }
      return sight
    }
    lastSight = seen
    return seen
  }

  /// Read the same form again without replacing the references of the last look.
  public func confirmation(
    _ number: Int, _ gen: Int, sight: Int, ref: Int?, x: Double? = nil, y: Double? = nil
  ) async throws(LentFault) -> InsideSight {
    try await whileItsOwn(number, gen) { sees async throws(LentFault) in
      guard let last = lastSight, last.number == sight else { throw .desk(.conflict) }
      var form = try await ask { system throws(DeskFault) in
        try system.confirmation(sight: sight, ref: ref)
      }
      guard parts.never.allows(form.app?.id, in: sees) else { throw .never }
      guard form.number == last.number, form.app == last.app, form.window == last.window else {
        throw .desk(.conflict)
      }
      let control = last.elements.first { $0.ref == ref }
      let unnamed = control?.label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true
      let hasPicture = form.elements.contains {
        $0.role == "image" && $0.label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
          && min($0.width, $0.height) >= 64
      }
      if form.isCut || unnamed || hasPicture {
        guard let cx = control.map({ $0.x + $0.width / 2 }) ?? x,
          let cy = control.map({ $0.y + $0.height / 2 }) ?? y,
          !parts.system.isSecret(),
          let image = await parts.screen.draw(
            sees, never: parts.never, longest: Int(max(size.width, size.height))),
          !parts.system.isSecret(),
          let picture = Jpeg.preview(image, center: ScreenPoint(x: cx, y: cy), size: size)
        else { throw .desk(.conflict) }
        form.picture = picture
        form.regionDigest = SHA256.hash(data: picture).map { String(format: "%02x", $0) }.joined()
      }
      return form
    }
  }

  /// The lent program is the one in front, or nothing is read.
  private func comesForward(_ sees: Loan.Sees) async throws(LentFault) {
    if parts.never.allows(await place({ $0.front() }), in: sees) { return }
    guard case .program(let one) = sees else { throw .never }
    try await ask { system throws(DeskFault) in try system.launch(one.id) }
    guard parts.never.allows(await place({ $0.front() }), in: sees) else {
      throw .desk(.conflict)
    }
  }

  public func programs(_ number: Int, _ gen: Int) async throws(LentFault) -> [InsideProgram] {
    try await whileItsOwn(number, gen) { sees async throws(LentFault) in
      let all = try await ask { system throws(DeskFault) in system.programs() }
      return all.filter { one in
        if case .program(let lent) = sees { return one.id == lent.id }
        return !parts.never.contains(one.id)
      }
    }
  }

  public func launch(_ number: Int, _ gen: Int, _ id: String) async throws(LentFault) {
    try await whileItsOwn(number, gen) { sees async throws(LentFault) in
      guard parts.never.allows(id, in: sees), id.lowercased() != NeverLent.panels else {
        throw .never
      }
      try await ask { system throws(DeskFault) in try system.launch(id) }
    }
  }

  // MARK: The hands of a bot

  public func act(
    _ number: Int, _ gen: Int, _ act: BotAct
  ) async throws(LentFault) -> InsideAim? {
    try await inTurn { () async throws(LentFault) in
      let sees = try self.isBots(number, gen)
      if let approved = act.approved {
        let ref: Int?
        var x: Double?
        var y: Double?
        switch act.target {
        case .element(let named): ref = named.ref
        case .point(let px, let py): (ref, x, y) = (nil, px, py)
        case nil: ref = self.lastSight?.elements.first { $0.states.contains(.focused) }?.ref
        }
        let live = try await self.confirmation(
          number, gen, sight: approved.number, ref: ref, x: x, y: y)
        guard approved.matches(live), live.regionDigest == act.regionDigest else {
          throw .desk(.conflict)
        }
      }
      // What was done is said to be done, also when somebody came right after it.
      do throws(LentFault) { return try await self.play(act, sees) } catch {
        _ = try self.isBots(number, gen)
        throw error
      }
    }
  }

  /// Looks up the target once more, and then does it with the hands that the owner has in the view too.
  private func play(_ act: BotAct, _ sees: Loan.Sees) async throws(LentFault) -> InsideAim? {
    let cut = cuts
    var aim: InsideAim?
    if let target = act.target {
      let found = try await ask { system throws(DeskFault) in
        switch target {
        case .element(let one): try system.aim(sight: one.sight, ref: one.ref)
        case .point(let x, let y): try system.under(x: x, y: y)
        }
      }
      if case .element(let named) = target {
        guard let now = found.element, now.role == named.role, now.label == named.label else {
          throw .desk(.conflict)
        }
      }
      aim = found
    }
    if let ref = act.toRef {
      guard let sight = act.sight, case .drag(let x, let y) = act.doing else {
        throw .desk(.invalid)
      }
      let to = try await ask { system throws(DeskFault) in try system.aim(sight: sight, ref: ref) }
      guard let dest = to.element, x >= dest.x, x <= dest.x + dest.width,
        y >= dest.y, y <= dest.y + dest.height
      else { throw .desk(.conflict) }
    }
    let isText = if case .text = act.doing { true } else { false }
    // A password is the owner's to type.
    if isText, aim?.element?.states.contains(.secret) == true { throw .desk(.secret) }
    let touches: [Touch]
    do throws(DeskFault) {
      touches = try act.touches(at: act.place(as: aim, on: size))
    } catch { throw .desk(error) }
    for (index, touch) in touches.enumerated() {
      if index > 0 { try? await parts.clock.sleep(seconds: Self.touchPause) }
      guard cut == cuts else { throw .desk(.conflict) }
      do throws(LentFault) {
        // The press before it may have led into such a field.
        if case .text = touch, parts.system.isSecret() { throw .desk(.secret) }
        try await play(touch, sees, until: act.until)
      } catch {
        if cut == cuts { release() }
        throw error
      }
    }
    return aim
  }

  private func play(_ touch: Touch, _ sees: Loan.Sees, until: Int? = nil) async throws(LentFault) {
    let cut = cuts
    try await mayGo(touch, sees)
    guard cut == cuts else { throw .desk(.conflict) }
    if let until, parts.clock.millis() >= until { throw .desk(.timeout) }
    if case .text(let text) = touch {
      for step in hands.liftModifiers() { try take(step) }
      for (index, letter) in text.enumerated() {
        if index % Self.lettersAtOnce == Self.lettersAtOnce - 1 {
          try? await parts.clock.sleep(seconds: Self.letterPause)
          guard cut == cuts else { throw .desk(.conflict) }
          if let until, parts.clock.millis() >= until { throw .desk(.unknown) }
          // Where the letters go now, as a window may have come up meanwhile.
          try await mayGo(touch, sees)
          guard cut == cuts else { throw .desk(.conflict) }
        }
        guard !parts.input.isTouched else {
          touched()
          throw .held
        }
        parts.input.type(letter)
      }
      return
    }
    let steps: [ScreenStep]
    do throws(DeskFault) { steps = try hands.steps(for: touch, on: size) } catch {
      throw .desk(error)
    }
    for step in steps { try take(step) }
  }
  private func take(_ step: ScreenStep) throws(LentFault) {
    guard !parts.input.isTouched else {
      touched()
      throw .held
    }
    parts.input.take(step)
  }

  /// Whether what is lent gets it, asked right before.
  private func mayGo(_ touch: Touch, _ sees: Loan.Sees) async throws(LentFault) {
    let id: String?
    switch touch {
    case .pointer(_, let x, let y, _), .scroll(let x, let y, _, _):
      id = await place { $0.owner(x: x, y: y) }
    case .key(_, isDown: false): return
    case .key, .text:
      // A program that does not say where its keyboard goes has it itself, when it is in front.
      id = await place { $0.focus() ?? $0.front() }
      if case .program = sees {
        guard parts.never.allows(await place({ $0.front() }), in: sees) else { throw .never }
      }
    }
    guard parts.never.allows(id, in: sees) else { throw .never }
  }

  // MARK: The owner in the view

  public func touch(_ number: Int, _ touch: Touch) async throws(LentFault) {
    try await inTurn { () async throws(LentFault) in
      let sees = try self.lent(number)
      guard !self.isHeld else { throw .held }
      try await self.play(touch, sees)
    }
  }
  public func releases(_ number: Int) throws(LentFault) {
    _ = try lent(number)
    release()
  }
  public func freeze(_ number: Int, _ gen: Int, _ isFrozen: Bool) throws(LentFault) {
    _ = try lent(number)
    guard gen >= self.gen else { throw .desk(.conflict) }
    (self.gen, self.isFrozen) = (gen, isFrozen)
    // Whoever had it before has their hands off it now.
    release()
  }

  /// Everything that is held goes up, and nothing that was under way goes on.
  private func release() {
    cuts += 1
    lastSight = nil
    for step in hands.release() { parts.input.take(step) }
  }

  // MARK: The picture

  public func look(_ number: Int, _ want: ScreenLook) throws(LentFault) {
    _ = try lent(number)
    // Asked for again it comes at once, also of a still screen.
    var one = captures[want.number] ?? Capture(want: want)
    (one.want, one.isForced, one.due) = (want, true, 0)
    captures[want.number] = one
    guard watching == nil else { return }
    watching = Task { [weak self, clock = parts.clock] in
      while await self?.looks(number) == true {
        guard (try? await clock.sleep(seconds: Self.lookEvery)) != nil else { return }
      }
    }
  }
  public func unlook(_ number: Int, _ look: Int) {
    if loan?.number == number { captures[look] = nil }
  }

  /// False: there is nothing to look for any more.
  private func looks(_ number: Int) async -> Bool {
    guard !Task.isCancelled, loan?.number == number, let sees = loan?.sees else { return false }
    guard !captures.isEmpty else {
      watching = nil
      return false
    }
    let now = parts.clock.millis()
    let due = captures.filter { !$0.value.isOnItsWay && $0.value.due <= now }
    for (look, one) in due.sorted(by: { $0.key < $1.key }) {
      let edge = one.want.maxEdge
      let image = await parts.screen.draw(sees, never: parts.never, longest: edge)
      guard !Task.isCancelled, loan?.number == number else { return false }
      if !pack(image, for: look, longest: edge, number) {
        ends(.failed)
        return false
      }
    }
    return true
  }

  /// False: there was no picture for too long.
  private func pack(_ image: CGImage?, for look: Int, longest edge: Int, _ number: Int) -> Bool {
    // Another size was asked for meanwhile, so the next look packs it.
    guard var one = captures[look], one.want.maxEdge == edge else { return true }
    defer { captures[look] = one }
    let now = parts.clock.millis()
    let pace = Int(1000 / max(one.want.fps, Self.slowest))
    one.due = now + pace
    var packed: Data?
    if let image {
      for quality in Self.qualities where packed == nil {
        packed = Jpeg.pack(image, quality: quality)
        if (packed?.count ?? 0) > Self.largestPicture { packed = nil }
      }
    }
    guard let packed else {
      let since = one.stuckSince ?? now
      one.stuckSince = since
      return now - since < Self.stuckAfter
    }
    one.stuckSince = nil
    if packed == one.last, !one.isForced { return true }
    (one.last, one.isForced, one.isOnItsWay) = (packed, false, true)
    // One bit for each millisecond is one kilobit a second.
    one.due = now + max(pace, packed.count * 8 / max(one.want.kbps, 1))
    let picture = ScreenPicture(
      look: look, data: packed, app: parts.system.front(), isSecret: parts.system.isSecret(),
      x: hands.place?.x, y: hands.place?.y)
    Task {
      let isWanted = await show(number, picture)
      guard loan?.number == number else { return }
      if isWanted { captures[look]?.isOnItsWay = false } else { captures[look] = nil }
    }
    return true
  }

  // MARK: One after the other, and away from the main thread

  private func inTurn<T: Sendable>(
    _ work: @escaping @MainActor () async throws(LentFault) -> T
  ) async throws(LentFault) -> T {
    let before = line
    let mine = Task { () -> Result<T, LentFault> in
      await before?.value
      do throws(LentFault) { return .success(try await work()) } catch { return .failure(error) }
    }
    line = Task { _ = await mine.value }
    return try await mine.value.get()
  }

  private func ask<T: Sendable>(
    _ work: @escaping @Sendable (any DeskSystem) throws(DeskFault) -> T
  ) async throws(LentFault) -> T {
    let (system, asking) = (parts.system, self.asking)
    let answer: Result<T, LentFault> = await withCheckedContinuation { one in
      asking.async {
        do throws(DeskFault) { one.resume(returning: .success(try work(system))) } catch {
          one.resume(returning: .failure(.desk(error)))
        }
      }
    }
    return try answer.get()
  }
  private func place(_ work: @escaping @Sendable (any LentPlaces) -> String?) async -> String? {
    let (places, asking) = (parts.places, self.asking)
    return await withCheckedContinuation { one in
      asking.async { one.resume(returning: work(places)) }
    }
  }
}
