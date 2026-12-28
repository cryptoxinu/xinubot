import CoreGraphics
import Darwin
import Foundation
import HostLine
import MacCore

/// The guest's screen, or one that a test plays.
@MainActor public protocol GuestScreen: AnyObject {
  /// Another one than before: the picture may have changed. Nil: nobody can say, so each picture has to be looked at.
  var mark: UInt64? { get }
  /// Nil: there is no picture yet.
  func draw() -> CGImage?
  func take(_ step: ScreenStep)
  func close()
}

/// The view of the guest and its one folder, as far as `xinu-vm` has a part in them (L60, rules 26 to 28 and 30 to 32). With
/// nobody who looks nothing is drawn or packed, and a still screen sends nothing.
@MainActor final class GuestDesk {
  /// So often is looked whether there is something new.
  static let lookEvery: Double = 1.0 / 30
  /// So long the window stays when nobody looks any more and nobody types.
  static let windowStays = 30_000
  /// The largest picture that the daemon takes.
  static let largestPicture = 2 * 1024 * 1024
  static let qualities = [0.6, 0.3, 0.1]
  static let slowest = 0.05
  /// A picture does not wait longer than this for the name of the app in front.
  static let frontWithin: Double = 0.5
  /// A helper that has not answered about it is not asked again for so long.
  static let frontAgain = 5_000
  /// Less than the ten seconds of the daemon's call.
  static let insideWithin: Double = 8
  static let mostFiles = 2
  /// After so many steps the guest gets a moment to take them.
  static let stepsAtOnce = 40
  static let stepPause: Double = 0.01
  /// Between two touches of a bot, as a hand would make them. Two clicks within it are a double click.
  static let touchPause: Double = 0.03
  static let mostKeys = 5
  /// After so long without one picture of what is new, a capture is no still one: the next want is told so.
  static let stuckAfter = 10_000

  private struct Capture {
    var want: ScreenLook
    var mark: UInt64?
    var last: Data?
    /// The next picture comes also when nothing has changed.
    var isForced = true
    /// The last one is still on its way to the daemon.
    var isOnItsWay = false
    var due = 0
    /// Since when there is something to show of which no picture could be made.
    var stuckSince: Int?
  }

  private let machine: any GuestMachine
  private let clock: any HostClock
  private let show: @MainActor (ScreenPicture) -> Void

  private var captures: [Int: Capture] = [:]
  private var screen: (any GuestScreen)?
  private var watching: Task<Void, Never>?
  private var usedAt = 0
  private var front: InsideLine?
  private var frontFrom = 0
  /// What the helper shows at `LinkPort.desk`. Nil: it has not said that it serves that port.
  private var value: String?

  private var hands = Hands()
  private var typing: Task<Void, Never>?
  /// Over which the helper types a text now that no key has.
  private var typingLine: InsideLine?
  /// Counts what ends all that is still being typed.
  private var cuts = 0

  private var gen = 0
  private var isFrozen = false
  private var files: [Int: InsideLine] = [:]
  private var asked: [UUID: InsideLine] = [:]
  /// Counts the rests and the takes. A connection that was begun before one is not used after it.
  private var turns = 0

  init(
    machine: any GuestMachine, clock: any HostClock,
    show: @escaping @MainActor (ScreenPicture) -> Void
  ) {
    self.machine = machine
    self.clock = clock
    self.show = show
  }

  /// `done` is called once.
  func take(_ ask: DeskAsk, _ done: @escaping @MainActor (DeskAnswer) -> Void) {
    switch ask {
    case .show(let want): done(begin(want))
    case .again(let look):
      guard captures[look] != nil else { return done(.refused(.notFound)) }
      captures[look]?.isForced = true
      captures[look]?.due = 0
      done(.done)
    case .hide(let look):
      captures[look] = nil
      done(.done)
    case .freeze(let gen, let isFrozen): done(freeze(gen, isFrozen))
    case .touch(let touch):
      let (before, cut) = (typing, cuts)
      typing = Task {
        await before?.value
        done(await play(touch, unless: cut))
      }
    case .releaseAll:
      release()
      done(.done)
    case .inside(let ask): Task { done(await inside(ask)) }
    case .file(let number, let ask): Task { done(await file(number, ask)) }
    case .dropFile(let number):
      files.removeValue(forKey: number)?.close(.conflict)
      done(.done)
    case .bot(let gen, .act(let act)):
      let (before, cut) = (typing, cuts)
      typing = Task {
        await before?.value
        done(await whileItsOwn(gen) { await play(act, unless: cut) })
      }
    case .bot(let gen, let ask): Task { done(await whileItsOwn(gen) { await read(ask) }) }
    }
  }

  /// The helper has said at its own port that it will show this value at `LinkPort.desk`. Nil: nobody has, so whoever listens
  /// there is not connected to. Nothing that was begun under another value goes on.
  func trust(_ value: String?) {
    guard value != self.value else { return }
    self.value = value
    turns += 1
    typingLine?.close(.conflict)
    closeFront()
    dropFiles()
    dropAsked()
  }

  /// The daemon has the last picture of this capture.
  func shown(_ look: Int) { captures[look]?.isOnItsWay = false }

  /// The processors are about to stand still, or the guest ends. What is held is let go before that.
  func rest() {
    turns += 1
    captures = [:]
    release()
    dropFiles()
    dropAsked()
    closeScreen()
    value = nil
  }

  // MARK: The picture

  private func begin(_ want: ScreenLook) -> DeskAnswer {
    guard open() != nil else { return .refused(.unsupported) }
    if captures[want.number] == nil {
      captures[want.number] = Capture(want: want)
    } else if let old = captures[want.number]?.want, old != want {
      captures[want.number]?.want = want
      // Another pace needs no other picture.
      if old.maxEdge != want.maxEdge { captures[want.number]?.isForced = true }
    }
    if let since = captures[want.number]?.stuckSince, clock.millis() - since >= Self.stuckAfter {
      return .refused(.timeout)
    }
    return .done
  }

  private func open() -> (any GuestScreen)? {
    usedAt = clock.millis()
    if screen == nil { screen = machine.openScreen() }
    if screen != nil, watching == nil {
      watching = Task { [weak self, clock] in
        while await self?.look() == true {
          guard (try? await clock.sleep(seconds: Self.lookEvery)) != nil else { return }
        }
      }
    }
    return screen
  }

  private func closeScreen() {
    watching?.cancel()
    watching = nil
    closeFront()
    screen?.close()
    screen = nil
  }

  private func closeFront() {
    front?.close(.conflict)
    front = nil
    frontFrom = 0
  }

  /// False: there is nothing to look for any more.
  private func look() async -> Bool {
    guard let screen, !Task.isCancelled else { return false }
    let now = clock.millis()
    guard !captures.isEmpty else {
      if now - usedAt < Self.windowStays { return true }
      release()
      closeScreen()
      return false
    }
    usedAt = now
    // Before it is drawn: what changes meanwhile counts as new the next time.
    let mark = screen.mark
    let due = captures.filter { _, one in
      !one.isOnItsWay && one.due <= now && (one.isForced || mark == nil || one.mark != mark)
    }
    guard !due.isEmpty else { return true }
    guard let image = screen.draw() else {
      for number in due.keys { stuck(number) }
      return true
    }
    let turn = turns
    let (app, isSecret) = await inFront()
    guard !Task.isCancelled else { return false }
    guard turn == turns else { return true }
    for (number, one) in due.sorted(by: { $0.key < $1.key }) where captures[number] != nil {
      pack(image, mark, for: number, as: one.want, app, isSecret)
    }
    return true
  }

  private func stuck(_ number: Int) {
    if captures[number]?.stuckSince == nil { captures[number]?.stuckSince = clock.millis() }
  }

  private func pack(
    _ image: CGImage, _ mark: UInt64?, for number: Int, as want: ScreenLook, _ app: String?,
    _ isSecret: Bool?
  ) {
    // Another size was asked for meanwhile, so the next look packs it.
    guard var one = captures[number], one.want.maxEdge == want.maxEdge else { return }
    defer { captures[number] = one }
    let now = clock.millis()
    let pace = Int(1000 / max(one.want.fps, Self.slowest))
    one.due = now + pace
    var packed: Data?
    for quality in Self.qualities where packed == nil {
      packed = Jpeg.pack(image, longest: want.maxEdge, quality: quality)
      if (packed?.count ?? 0) > Self.largestPicture { packed = nil }
    }
    guard let packed else {
      one.stuckSince = one.stuckSince ?? now
      return
    }
    one.mark = mark
    one.stuckSince = nil
    if packed == one.last, !one.isForced { return }
    one.last = packed
    one.isForced = false
    one.isOnItsWay = true
    // One bit for each millisecond is one kilobit a second.
    one.due = now + max(pace, packed.count * 8 / max(one.want.kbps, 1))
    show(
      ScreenPicture(
        look: number, data: packed, app: app, isSecret: isSecret, x: hands.place?.x,
        y: hands.place?.y))
  }

  /// What the helper inside says of the app in front. Nil for each: nobody can say. The connection, the hello and the answer
  /// have the half second together.
  private func inFront() async -> (app: String?, isSecret: Bool?) {
    let until = clock.millis() + Int(Self.frontWithin * 1000)
    if front == nil || front?.ended != nil {
      front = nil
      guard value != nil, clock.millis() >= frontFrom else { return (nil, nil) }
      let turn = turns
      frontFrom = clock.millis() + Self.frontAgain
      guard let line = await connect(until: until) else { return (nil, nil) }
      guard turn == turns else {
        line.close(.conflict)
        return (nil, nil)
      }
      front = line
    }
    guard let asked = front else { return (nil, nil) }
    let says = await asked.ask(.front, within: seconds(until: until))
    guard case .front(let app, let isSecret) = says else {
      asked.close(.failed)
      if front === asked {
        front = nil
        frontFrom = clock.millis() + Self.frontAgain
      }
      return (nil, nil)
    }
    return (app, isSecret)
  }

  // MARK: The way to the helper

  private func seconds(until: Int) -> Double { Double(until - clock.millis()) / 1000 }

  /// A connection to the helper, on which it has to show its value before anything is written. Nil: the helper serves no such
  /// port, nobody took the connection in time, or whoever served it is not the one any more.
  private func connect(until: Int) async -> InsideLine? {
    guard let value else { return nil }
    let turn = turns
    guard let end = await reach(until: until) else { return nil }
    guard turn == turns else {
      Darwin.close(end)
      return nil
    }
    return InsideLine(end, shows: value, clock: clock, until: until)
  }

  /// The framework gives no time by which a connection stands or fails, so one that comes too late is closed here.
  private func reach(until: Int) async -> Int32? {
    let left = seconds(until: until)
    return await withCheckedContinuation { one in
      let first = First(one)
      let limit = Task { [clock] in
        guard (try? await clock.sleep(seconds: left)) != nil else { return }
        _ = first.give(nil)
      }
      Task { [machine] in
        let end = await machine.call(port: LinkPort.desk)
        limit.cancel()
        if !first.give(end), let end { Darwin.close(end) }
      }
    }
  }

  // MARK: The owner's hands

  private func play(_ touch: Touch, unless cut: Int) async -> DeskAnswer {
    guard cut == cuts else { return .refused(.conflict) }
    guard let screen = open() else { return .refused(.unsupported) }
    var next = hands
    let steps: [ScreenStep]
    do { steps = try next.steps(for: touch) } catch {
      if error == .unsupported, case .text(let text) = touch {
        return await type(text, on: screen, unless: cut)
      }
      return .refused(error)
    }
    hands = next
    for (index, step) in steps.enumerated() {
      screen.take(step)
      guard index % Self.stepsAtOnce == Self.stepsAtOnce - 1 else { continue }
      try? await clock.sleep(seconds: Self.stepPause)
      // Whoever let go of everything meanwhile has cut this text short.
      guard cut == cuts else { return .refused(.conflict) }
    }
    return .done
  }

  /// A text with a character that no key has, by the helper inside. The connection is there for this text alone, so its end is
  /// the end of the typing.
  private func type(
    _ text: String, on screen: any GuestScreen, unless cut: Int
  ) async -> DeskAnswer {
    // The guest puts together what is held here and what is typed there.
    for step in hands.liftModifiers() { screen.take(step) }
    let until = clock.millis() + Int(Self.insideWithin * 1000)
    let line = await connect(until: until)
    defer { line?.close(.conflict) }
    guard cut == cuts else { return .refused(.conflict) }
    guard let line else { return .refused(.unsupported) }
    typingLine = line
    defer { if typingLine === line { typingLine = nil } }
    return Self.answer(await line.ask(.type(text), within: seconds(until: until)))
  }

  /// First the keys go up, then whoever types inside is stopped.
  private func release() {
    cuts += 1
    let steps = hands.release()
    for step in steps { screen?.take(step) }
    typingLine?.close(.conflict)
    typingLine = nil
  }

  /// What is under way of a bot ends here: its hands with `release`, what it reads and its files with their connections.
  private func freeze(_ gen: Int, _ isFrozen: Bool) -> DeskAnswer {
    guard gen >= self.gen else { return .refused(.conflict) }
    self.gen = gen
    self.isFrozen = isFrozen
    // Whoever had it before has their hands off it now.
    release()
    if isFrozen {
      turns += 1
      dropFiles()
      dropAsked()
    }
    // So that the helper knows which programs are the owner's. Nobody waits for it: one that does not know says so when asked.
    if value != nil { Task { _ = await inside(.taken(isFrozen)) } }
    return .done
  }

  // MARK: The bot's hands

  /// The owner's hand wins at once: nothing begins while they have this Mac, and nothing that was read reaches the bot then.
  private func whileItsOwn(
    _ gen: Int, _ work: () async -> DeskAnswer
  ) async -> DeskAnswer {
    guard !isFrozen, gen >= self.gen else { return .refused(.conflict) }
    let turn = turns
    let answer = await work()
    return !isFrozen && gen >= self.gen && turn == turns ? answer : .refused(.conflict)
  }

  private func read(_ ask: BotAsk) async -> DeskAnswer {
    switch ask {
    case .sight: await inside(.sight)
    case .programs: await inside(.programs)
    case .launch(let id): await inside(.launch(id: id))
    case .act: .refused(.invalid)
    }
  }

  /// Looks up the target once more, and then does it with the hands that the owner has too.
  private func play(_ act: BotAct, unless cut: Int) async -> DeskAnswer {
    guard cut == cuts else { return .refused(.conflict) }
    guard open() != nil else { return .refused(.unsupported) }
    var aim: InsideAim?
    if let target = act.target {
      let answer = await inside(Self.ask(for: target))
      guard cut == cuts else { return .refused(.conflict) }
      guard case .says(.aimed(let found)) = answer else { return answer }
      if case .element(let named) = target {
        guard let now = found.element, now.role == named.role, now.label == named.label else {
          return .refused(.conflict)
        }
      }
      aim = found
    }
    if case .text = act.doing {
      // A password is the owner's to type, also where only the keyboard says that it goes into such a field.
      if aim?.element?.states.contains(.secret) == true { return .refused(.secret) }
      if aim == nil, await inFront().isSecret == true { return .refused(.secret) }
    }
    let touches: [Touch]
    do { touches = try Self.touches(for: act, at: Self.place(of: act.target, as: aim)) } catch {
      return .refused(error)
    }
    for (index, touch) in touches.enumerated() {
      if index > 0 { try? await clock.sleep(seconds: Self.touchPause) }
      guard cut == cuts else { return .refused(.conflict) }
      let answer = await play(touch, unless: cut)
      guard answer == .done else {
        if cut == cuts { release() }
        return answer
      }
    }
    return aim.map { .says(.aimed($0)) } ?? .done
  }

  private static func ask(for target: BotAct.Target) -> InsideAsk {
    switch target {
    case .element(let one): .aim(sight: one.sight, ref: one.ref)
    case .point(let x, let y): .under(x: x, y: y)
    }
  }

  /// The middle of what is seen of an element.
  private static func place(of target: BotAct.Target?, as aim: InsideAim?) -> ScreenPoint? {
    switch target {
    case nil: return nil
    case .point(let x, let y): return ScreenPoint(x: x, y: y)
    case .element:
      guard let one = aim?.element else { return nil }
      let (right, below) = (Double(GuestConfiguration.width), Double(GuestConfiguration.height))
      let (left, top) = (max(one.x, 0), max(one.y, 0))
      let (end, foot) = (min(one.x + one.width, right), min(one.y + one.height, below))
      guard end > left, foot > top else { return nil }
      return ScreenPoint(x: (left + end) / 2, y: (top + foot) / 2)
    }
  }

  private static func touches(
    for act: BotAct, at place: ScreenPoint?
  ) throws(DeskFault) -> [Touch] {
    // It was there, and nothing of it lies on the screen any more.
    if act.target != nil, place == nil { throw .conflict }
    let press = { (button: Touch.Button, at: ScreenPoint) -> [Touch] in
      [
        .pointer(phase: .down, x: at.x, y: at.y, button: button),
        .pointer(phase: .up, x: at.x, y: at.y, button: button),
      ]
    }
    switch act.doing {
    case .text(let text, let replaces):
      let goThere = place.map { press(.left, $0) } ?? []
      return goThere + (replaces ? chord(["MetaLeft", "KeyA"]) : []) + [.text(text)]
    case .keys(let names):
      guard (1...mostKeys).contains(names.count) else { throw .invalid }
      return chord(names)
    default: break
    }
    guard let place else { throw .invalid }
    let move = Touch.pointer(phase: .move, x: place.x, y: place.y, button: .left)
    switch act.doing {
    case .click(let button, let count):
      guard (1...3).contains(count) else { throw .invalid }
      return [move] + (0..<count).flatMap { _ in press(button, place) }
    case .hover: return [move]
    case .scroll(let dx, let dy): return [.scroll(x: place.x, y: place.y, dx: dx, dy: dy)]
    case .drag(let toX, let toY):
      let half = (x: (place.x + toX) / 2, y: (place.y + toY) / 2)
      return [
        move, .pointer(phase: .down, x: place.x, y: place.y, button: .left),
        .pointer(phase: .move, x: half.x, y: half.y, button: .left),
        .pointer(phase: .move, x: toX, y: toY, button: .left),
        .pointer(phase: .up, x: toX, y: toY, button: .left),
      ]
    case .text, .keys: throw .invalid
    }
  }

  private static func chord(_ names: [String]) -> [Touch] {
    names.map { .key(code: $0, isDown: true) }
      + names.reversed().map { .key(code: $0, isDown: false) }
  }

  // MARK: What only a program inside can do

  private func inside(_ ask: InsideAsk) async -> DeskAnswer {
    let (turn, until) = (turns, clock.millis() + Int(Self.insideWithin * 1000))
    let line = await connect(until: until)
    defer { line?.close(.conflict) }
    guard turn == turns else { return .refused(.conflict) }
    guard let line else { return .refused(.unsupported) }
    let id = UUID()
    asked[id] = line
    defer { asked[id] = nil }
    return Self.answer(await line.ask(ask, within: seconds(until: until)))
  }

  private func file(_ number: Int, _ ask: InsideAsk) async -> DeskAnswer {
    guard !isFrozen else { return .refused(.conflict) }
    var isFirst = false
    switch ask {
    case .open, .lay: isFirst = true
    default: break
    }
    if isFirst {
      let turn = turns
      guard files[number] == nil, files.count < Self.mostFiles else { return .refused(.conflict) }
      let made = await connect(until: clock.millis() + Int(Self.insideWithin * 1000))
      guard turn == turns, files[number] == nil, files.count < Self.mostFiles else {
        made?.close(.conflict)
        return .refused(.conflict)
      }
      guard let made else { return .refused(.unsupported) }
      files[number] = made
    }
    guard let line = files[number] else { return .refused(.conflict) }
    let says = await line.ask(ask, within: Self.insideWithin)
    var isOver = false
    switch (ask, says) {
    case (_, .refused), (_, .piece(_, isLast: true)), (.piece(_, isLast: true), _): isOver = true
    default: break
    }
    if isOver, files[number] === line { files[number] = nil }
    if isOver { line.close(.conflict) }
    return Self.answer(says)
  }

  private func dropFiles() {
    for line in files.values { line.close(.conflict) }
    files = [:]
  }

  private func dropAsked() {
    for line in asked.values { line.close(.conflict) }
    asked = [:]
  }

  private static func answer(_ says: InsideSays) -> DeskAnswer {
    if case .refused(let why) = says { .refused(why) } else { .says(says) }
  }
}

/// Of two that both could give the answer the first one does.
@MainActor private final class First {
  private var one: CheckedContinuation<Int32?, Never>?
  init(_ one: CheckedContinuation<Int32?, Never>) { self.one = one }

  /// False: the answer was given already.
  func give(_ end: Int32?) -> Bool {
    guard let one else { return false }
    self.one = nil
    one.resume(returning: end)
    return true
  }
}
