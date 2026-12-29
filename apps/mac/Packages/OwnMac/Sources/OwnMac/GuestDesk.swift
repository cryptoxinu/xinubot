import CoreGraphics
import CryptoKit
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
  /// After so long without one picture of what is new, a capture is no still one: the next want is told so.
  static let stuckAfter = 10_000

  static let size = ScreenSize(
    width: Double(GuestConfiguration.width), height: Double(GuestConfiguration.height))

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
  private var imageAtLook: CGImage?
  private var sight: InsideSight? {
    didSet { if sight == nil { imageAtLook = nil } }
  }
  private var keyboard: InsideElement?
  private var inputs = 0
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
        let beforeInput = inputs
        let answer = await whileItsOwn(gen) { await play(act, unless: cut) }
        if case .refused = answer, inputs != beforeInput {
          sight = nil
          keyboard = nil
          done(.refused(.unknown))
        } else {
          done(answer)
        }
      }
    case .bot(let gen, let ask): Task { done(await whileItsOwn(gen) { await read(ask) }) }
    }
  }

  /// The helper has said at its own port that it will show this value at `LinkPort.desk`. Nil: nobody has, so whoever listens
  /// there is not connected to. Nothing that was begun under another value goes on.
  func trust(_ value: String?) {
    guard value != self.value else { return }
    self.value = value
    sight = nil
    keyboard = nil
    turns += 1
    release()
    closeFront()
    dropFiles()
    dropAsked()
  }

  /// The daemon has the last picture of this capture.
  func shown(_ look: Int) { captures[look]?.isOnItsWay = false }

  /// The processors are about to stand still, or the guest ends. What is held is let go before that.
  func rest() {
    sight = nil
    keyboard = nil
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
    do { steps = try next.steps(for: touch, on: Self.size) } catch {
      if error == .unsupported, case .text(let text) = touch {
        return await type(text, on: screen, unless: cut)
      }
      return .refused(error)
    }
    hands = next
    var sent = 0
    for step in steps {
      screen.take(step)
      inputs += 1
      sent += 1
      guard sent >= Self.stepsAtOnce else { continue }
      // Text strokes have no entry in hands.release(). Yield only with both the letter and Shift up.
      switch step {
      case .key(_, false, _, let flags) where flags.isEmpty: break
      case .modifier(_, let flags) where flags.isEmpty: break
      default: continue
      }
      sent = 0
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
    var part = text[...]
    while !part.isEmpty {
      guard cut == cuts else { return .refused(.conflict) }
      let piece = part.prefix(512)
      inputs += 1
      let result = Self.answer(await line.ask(.type(String(piece)), within: Self.insideWithin))
      guard result == .done else { return result }
      part = part[piece.endIndex...]
    }
    return .done
  }

  /// First the keys go up, then whoever types inside is stopped.
  private func release() {
    cuts += 1
    let steps = hands.release()
    for step in steps { screen?.take(step) }
    typingLine?.stopTyping()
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
      sight = nil
      keyboard = nil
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
    if case .says(.written) = answer { return answer }
    return !isFrozen && gen >= self.gen && turn == turns ? answer : .refused(.conflict)
  }

  private func read(_ ask: BotAsk) async -> DeskAnswer {
    switch ask {
    case .sight:
      let answer = await inside(.sight)
      if case .says(.sight(let now)) = answer {
        sight = now
        imageAtLook =
          now.elements.contains { $0.states.contains(.secret) && $0.states.contains(.focused) }
          ? nil : open()?.draw()
        keyboard = now.elements.first { $0.states.contains(.focused) }
      }
      return answer
    case .confirm(let number, let ref, let x, let y):
      guard sight?.number == number else { return .refused(.conflict) }
      let answer = await inside(.confirm(sight: number, ref: ref))
      guard case .says(.sight(var form)) = answer else { return answer }
      let item = sight?.elements.first { $0.ref == ref }
      let center = item.map { ScreenPoint(x: $0.x + $0.width / 2, y: $0.y + $0.height / 2) }
      form.picture = nil
      form.regionDigest = nil
      if await inFront().isSecret == false, let x = center?.x ?? x, let y = center?.y ?? y,
        let image = open()?.draw()
      {
        let point = ScreenPoint(x: x, y: y)
        form.picture = region(point, in: image)
        form.regionDigest = digest(form, at: item, point: point, in: image, preview: form.picture)
      }
      return .says(.sight(form))
    case .programs: return await inside(.programs)
    case .launch(let id):
      sight = nil
      keyboard = nil
      return await inside(.launch(id: id))
    case .act: return .refused(.invalid)
    }
  }

  private func under(_ x: Double, _ y: Double, by until: Int) async -> InsideAim? {
    guard let sight, let app = sight.app,
      case .says(.aimed(let now)) = await inside(.under(x: x, y: y), by: until),
      now.app == app.name, now.window == sight.window
    else { return nil }
    let expected = sight.elements.filter {
      x >= $0.x && y >= $0.y && x <= $0.x + $0.width && y <= $0.y + $0.height
    }.min { $0.width * $0.height < $1.width * $1.height }
    if let expected {
      guard let hit = now.element, hit.role == expected.role, hit.label == expected.label,
        hit.ref == expected.ref
          || (hit.x == expected.x && hit.y == expected.y && hit.width == expected.width
            && hit.height == expected.height)
      else { return nil }
    } else {
      guard now.element == nil, let before = patch(imageAtLook, x, y),
        before == patch(open()?.draw(), x, y)
      else { return nil }
    }
    return now
  }

  private func patch(_ image: CGImage?, _ x: Double, _ y: Double) -> Data? {
    guard let image else { return nil }
    let bounds = CGRect(x: 0, y: 0, width: image.width, height: image.height)
    let area = CGRect(x: x.rounded() - 10, y: y.rounded() - 10, width: 21, height: 21).intersection(
      bounds)
    guard !area.isEmpty, let part = image.cropping(to: area) else { return nil }
    return Jpeg.pack(part, longest: 21, quality: 0.8)
  }

  /// An unnamed picture smaller than this on either side is an icon or avatar.
  private static let contentSide = 64.0

  private func digest(
    _ form: InsideSight, at control: InsideElement?, point: ScreenPoint, in image: CGImage,
    preview: Data? = nil
  ) -> String? {
    var hash = SHA256()
    if form.isCut || control == nil
      || (["button", "menu item", "image"].contains(control?.role ?? "")
        && control?.label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == true)
    {
      guard let picture = preview ?? region(point, in: image) else { return nil }
      hash.update(data: picture)
    } else {
      let pictures = form.elements.filter {
        $0.role == "image" && $0.label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
          && min($0.width, $0.height) >= Self.contentSide
      }
      guard !pictures.isEmpty else { return nil }
      let bounds = CGRect(x: 0, y: 0, width: image.width, height: image.height)
      for item in pictures {
        let rect = CGRect(x: item.x, y: item.y, width: item.width, height: item.height)
          .intersection(bounds)
        guard !rect.isEmpty, let crop = image.cropping(to: rect),
          let bytes = Jpeg.pack(crop, longest: max(crop.width, crop.height), quality: 0.9)
        else { return nil }
        hash.update(data: bytes)
      }
    }
    return hash.finalize().map { String(format: "%02x", $0) }.joined()
  }

  private func region(_ center: ScreenPoint, in image: CGImage) -> Data? {
    let bounds = CGRect(x: 0, y: 0, width: image.width, height: image.height)
    let width = InsideElement.regionWidth
    let height = InsideElement.regionHeight
    let area = CGRect(
      x: center.x.rounded() - width / 2, y: center.y.rounded() - height / 2, width: width,
      height: height
    ).intersection(bounds)
    guard !area.isEmpty, let part = image.cropping(to: area) else { return nil }
    for quality in Self.qualities {
      if let data = Jpeg.pack(part, longest: 1024, quality: quality), data.count <= 300_000 {
        return data
      }
    }
    return nil
  }

  private func write(_ text: String, field: BotAct.Named, until: Int, unless cut: Int) async
    -> DeskAnswer
  {
    guard clock.millis() < until, let line = await connect(until: until) else {
      return .refused(.timeout)
    }
    defer { line.close(.conflict) }
    guard cuts == cut else { return .refused(.conflict) }
    typingLine = line
    defer { if typingLine === line { typingLine = nil } }
    inputs += 1
    // Leave time for the guest to return the count over this same connection.
    return Self.answer(
      await line.ask(
        .write(text: text, until: until - 100, field: field), within: seconds(until: until)))
  }

  private func focused(_ expected: InsideElement, typing: Bool, by until: Int) async -> Bool {
    guard let sight,
      case .says(.aimed(let now)) = await inside(
        .focus(sight: sight.number, ref: expected.ref), by: until),
      now.app == sight.app?.name, now.window == sight.window,
      let item = now.element, item.ref == expected.ref, item.label == expected.label,
      item.role == expected.role,
      item.states.contains(.focused), !item.states.contains(.secret),
      !item.states.contains(.disabled)
    else { return false }
    return !typing || item.states.contains(.editable)
  }

  /// A single guest request reads the entire form and hit-tests. Only this actor has the
  /// VM framebuffer and input device. From the final comparison to input there is no suspension.
  private func commit(
    _ given: BotAct, approved: InsideSight, until: Int, unless cut: Int, retries: Int = 3,
    retryUntil: Int? = nil
  ) async
    -> DeskAnswer
  {
    guard let sight, approved.number == sight.number, approved.app == sight.app,
      approved.window == sight.window
    else { return .refused(.conflict) }
    var act = given
    switch act.doing {
    case .keys(let keys):
      guard keys.last == "Enter", let keyboard else { return .refused(.conflict) }
      if case .element(let target) = act.target, target.ref != keyboard.ref {
        return .refused(.conflict)
      }
      act.target = .element(
        .init(sight: sight.number, ref: keyboard.ref, role: keyboard.role, label: keyboard.label))
    case .click(.left, _):
      // A second click after submission would act on an unexamined window.
      act.doing = .click(.left, count: 1)
    default: return .refused(.invalid)
    }
    let answer = await inside(.check(act), by: retryUntil ?? until)
    guard case .says(.checked(let live, let aim)) = answer else {
      if retryUntil != nil, case .refused(.timeout) = answer { return .refused(.conflict) }
      if case .refused = answer { return answer }
      return .refused(.conflict)
    }
    guard cut == cuts, !isFrozen, clock.millis() < (retryUntil ?? until),
      self.sight?.number == approved.number, approved.matches(live),
      aim.app == approved.app?.name, aim.window == approved.window,
      let point = act.place(as: aim, on: Self.size), let screen = open()
    else { return .refused(.conflict) }
    switch act.target {
    case .element(let named):
      guard let hit = aim.element, hit.ref == named.ref, hit.role == named.role,
        hit.label == named.label,
        !hit.states.contains(.secret), !hit.states.contains(.disabled)
      else { return .refused(.conflict) }
      if case .keys = act.doing, !hit.states.contains(.focused) { return .refused(.conflict) }
    case .point:
      guard aim.element == nil, act.regionDigest != nil else { return .refused(.conflict) }
    case nil: return .refused(.invalid)
    }
    if let expected = act.regionDigest {
      guard let image = screen.draw(),
        let actual = digest(live, at: aim.element, point: point, in: image)
      else { return .refused(.conflict) }
      if actual != expected {
        // A caret may be in the other phase. Never reuse a hit across the wait.
        let end = retryUntil ?? min(until, clock.millis() + 1500)
        guard retries > 0, seconds(until: end) > 0.35,
          (try? await clock.sleep(seconds: 0.35)) != nil,
          cut == cuts, !isFrozen, clock.millis() < end
        else { return .refused(.conflict) }
        return await commit(
          given, approved: approved, until: until, unless: cut,
          retries: retries - 1, retryUntil: end)
      }
    }
    var next = hands
    var steps: [ScreenStep] = []
    do {
      for touch in try act.touches(at: point) {
        steps += try next.steps(for: touch, on: Self.size)
      }
    } catch { return .refused(error) }
    guard clock.millis() < until else { return .refused(.timeout) }
    hands = next
    for step in steps {
      screen.take(step)
      inputs += 1
    }
    return .says(.aimed(aim))
  }

  /// Looks up the target once more, and then does it with the hands that the owner has too.
  private func play(_ act: BotAct, unless cut: Int) async -> DeskAnswer {
    guard cut == cuts else { return .refused(.conflict) }
    guard open() != nil else { return .refused(.unsupported) }
    if let number = act.sight, number != sight?.number { return .refused(.conflict) }
    let until = act.until ?? (clock.millis() + Int(Self.insideWithin * 1000))
    guard clock.millis() < until else { return .refused(.timeout) }
    if let approved = act.approved {
      return await commit(act, approved: approved, until: until, unless: cut)
    }
    var resolved = act
    var aim: InsideAim?
    switch act.target {
    case .element(let named):
      let request: InsideAsk
      if case .keys = act.doing {
        request = .focus(sight: named.sight, ref: named.ref)
      } else {
        request = .aim(sight: named.sight, ref: named.ref)
      }
      let answer = await inside(request, by: until)
      guard cut == cuts else { return .refused(.conflict) }
      guard case .says(.aimed(let found)) = answer else { return answer }
      guard let now = found.element, now.ref == named.ref, now.role == named.role,
        now.label == named.label
      else {
        return .refused(.conflict)
      }
      if let sight {
        guard named.sight == sight.number, found.app == sight.app?.name,
          found.window == sight.window
        else {
          return .refused(.conflict)
        }
      }
      aim = found
    case .point(let x, let y):
      guard let found = await under(x, y, by: until) else { return .refused(.conflict) }
      aim = found
    case nil: break
    }
    let field = aim?.element ?? keyboard
    switch act.doing {
    case .drag(let x, let y):
      if let ref = act.toRef {
        guard let sight, let expected = sight.elements.first(where: { $0.ref == ref }),
          case .says(.aimed(let end)) = await inside(.aim(sight: sight.number, ref: ref), by: until),
          end.app == sight.app?.name, end.window == sight.window,
          let item = end.element, item.ref == ref, item.role == expected.role,
          item.label == expected.label
        else { return .refused(.conflict) }
        resolved.doing = .drag(toX: item.x + item.width / 2, toY: item.y + item.height / 2)
      } else if await under(x, y, by: until) == nil {
        return .refused(.conflict)
      }
    case .text:
      if field?.states.contains(.secret) == true { return .refused(.secret) }
      if aim == nil, await inFront().isSecret == true { return .refused(.secret) }
      guard let field, field.states.contains(.editable), !field.states.contains(.disabled) else {
        return .refused(.conflict)
      }
    case .keys:
      guard let field else { return .refused(.conflict) }
      if aim == nil {
        guard await focused(field, typing: false, by: until) else { return .refused(.conflict) }
      } else {
        guard field.states.contains(.focused), !field.states.contains(.secret),
          !field.states.contains(.disabled)
        else { return .refused(.conflict) }
        keyboard = field
      }
    default: break
    }
    let touches: [Touch]
    do { touches = try resolved.touches(at: act.place(as: aim, on: Self.size)) } catch {
      return .refused(error)
    }
    for (index, touch) in touches.enumerated() {
      if index > 0 { try? await clock.sleep(seconds: Self.touchPause) }
      guard cut == cuts else { return .refused(.conflict) }
      if case .text = act.doing {
        let check: Bool
        switch touch {
        case .key(_, true), .text: check = true
        default: check = false
        }
        if check {
          guard let field, await focused(field, typing: true, by: until), cut == cuts else {
            if cut == cuts { release() }
            return .refused(.conflict)
          }
          keyboard = field
        }
      }
      guard clock.millis() < until else {
        release()
        return .refused(.timeout)
      }
      if case .text(let text) = touch, act.until != nil {
        guard let field, let sight else { return .refused(.conflict) }
        let named = BotAct.Named(
          sight: sight.number, ref: field.ref, role: field.role, label: field.label)
        return await write(text, field: named, until: until, unless: cut)
      }
      let answer = await play(touch, unless: cut)
      guard answer == .done else {
        if cut == cuts { release() }
        return answer
      }
    }
    return aim.map { .says(.aimed($0)) } ?? .done
  }

  // MARK: What only a program inside can do

  private func inside(_ ask: InsideAsk, by deadline: Int? = nil) async -> DeskAnswer {
    let turn = turns
    let until = deadline ?? (clock.millis() + Int(Self.insideWithin * 1000))
    guard clock.millis() < until else { return .refused(.timeout) }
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
