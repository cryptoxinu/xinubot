import CoreGraphics
import Foundation
import HelperTestSupport
import ImageIO
import MacCore
import Testing

@testable import OwnMac

/// A screen without a guest. It writes down what is done to it.
@MainActor final class FakeScreen: GuestScreen {
  var mark: UInt64? = 1
  var grey: CGFloat = 0.2
  var caret = false
  private(set) var draws = 0
  private(set) var steps: [ScreenStep] = []
  private(set) var isClosed = false
  /// No picture can be made of it.
  var isBlank = false

  /// As when something moves inside.
  func change() {
    mark = mark.map { $0 + 1 }
    grey = grey > 0.8 ? 0.1 : grey + 0.1
  }
  func draw() -> CGImage? {
    draws += 1
    guard !isBlank else { return nil }
    let context = CGContext(
      data: nil, width: 1440, height: 900, bitsPerComponent: 8, bytesPerRow: 0,
      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
    context?.setFillColor(gray: grey, alpha: 1)
    context?.fill(CGRect(x: 0, y: 0, width: 1440, height: 900))
    if caret {
      context?.setFillColor(gray: 0, alpha: 1)
      context?.fill(CGRect(x: 90, y: 815, width: 2, height: 16))
    }
    return context?.makeImage()
  }
  func take(_ step: ScreenStep) { steps.append(step) }
  func close() { isClosed = true }
}

@MainActor private final class DeskLab {
  let clock = TestClock()
  let machine = FakeMachine()
  var pictures: [ScreenPicture] = []
  private(set) var desk: GuestDesk!

  init() {
    desk = GuestDesk(
      machine: machine, clock: clock, show: { [weak self] in self?.pictures.append($0) })
    desk.trust(FakeMachine.value)
  }

  var screen: FakeScreen? { machine.screens.last }

  func ask(_ ask: DeskAsk, at location: SourceLocation = #_sourceLocation) async -> DeskAnswer {
    // A deadline on the test clock cannot free a test that forgot to move it.
    let (answers, reply) = AsyncStream.makeStream(of: DeskAnswer.self)
    let limit = Task {
      try await Task.sleep(for: .seconds(10))
      reply.finish()
    }
    defer { limit.cancel() }
    desk.take(ask) {
      reply.yield($0)
      reply.finish()
    }
    var next = answers.makeAsyncIterator()
    guard let answer = await next.next() else {
      Issue.record("No answer to \(ask)", sourceLocation: location)
      desk.rest()
      clock.advance(GuestDesk.insideWithin)
      return .refused(.timeout)
    }
    return answer
  }
  func show(_ number: Int = 1, edge: Int = 1280, fps: Double = 10) async -> DeskAnswer {
    await ask(.show(ScreenLook(number: number, maxEdge: edge, fps: fps, kbps: 100_000)))
  }
  func eventually(_ holds: () -> Bool) async {
    while !holds(), !Task.isCancelled { try? await Task.sleep(for: .milliseconds(1)) }
  }
  /// The clock goes on by a look whenever somebody waits, until it holds.
  func inTime(_ holds: () -> Bool) async {
    while !holds(), !Task.isCancelled { await look() }
  }
  func looks(_ count: Int) async { for _ in 0..<count { await look() } }
  private func look() async {
    clock.advance(GuestDesk.lookEvery + 0.001)
    try? await Task.sleep(for: .milliseconds(1))
  }
}

/// What a played helper remembers.
@MainActor private final class Kept<Value> {
  var value: Value
  init(_ value: Value) { self.value = value }
}

private func size(of jpeg: Data) -> CGSize? {
  guard let source = CGImageSourceCreateWithData(jpeg as CFData, nil),
    let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
  else { return nil }
  return CGSize(width: image.width, height: image.height)
}

@Suite("mac.view", .timeLimit(.minutes(1))) @MainActor struct GuestDeskTests {
  private let lab = DeskLab()

  @Test func theFirstPictureComesAtOnceAndAStillScreenSendsNoOther() async throws {
    #expect(await lab.show() == .done)
    await lab.eventually { lab.pictures.count == 1 }
    let first = try #require(lab.pictures.first)
    #expect(first.look == 1 && first.data.prefix(3) == Data([0xff, 0xd8, 0xff]))
    #expect(size(of: first.data) == CGSize(width: 1280, height: 800))
    #expect(first.app == nil && first.isSecret == nil, "nobody inside can say")
    lab.desk.shown(1)
    await lab.looks(60)
    #expect(lab.pictures.count == 1 && lab.screen?.draws == 1, "nothing is drawn either")
    lab.screen?.change()
    await lab.inTime { lab.pictures.count == 2 }
    #expect(lab.pictures[1].data != first.data)
  }

  @Test func theNextOneWaitsUntilTheLastHasBeenTaken() async {
    _ = await lab.show()
    await lab.eventually { lab.pictures.count == 1 }
    for _ in 0..<5 {
      lab.screen?.change()
      await lab.looks(10)
    }
    #expect(lab.pictures.count == 1)
    lab.desk.shown(1)
    await lab.inTime { lab.pictures.count == 2 }
  }

  @Test func withoutASignOfTheSurfaceTheSamePictureStaysHereToo() async {
    _ = await lab.show()
    lab.screen?.mark = nil
    await lab.inTime { lab.pictures.count == 1 }
    lab.desk.shown(1)
    let draws = lab.screen?.draws ?? 0
    await lab.looks(30)
    #expect((lab.screen?.draws ?? 0) > draws && lab.pictures.count == 1)
    lab.screen?.grey = 0.9
    await lab.inTime { lab.pictures.count == 2 }
  }

  @Test func asManyAsWereAskedForAndEachInItsSize() async {
    _ = await lab.show(1, edge: 1280, fps: 10)
    _ = await lab.show(2, edge: 320, fps: 0.1)
    await lab.inTime { lab.pictures.count == 2 }
    #expect(lab.pictures.map { size(of: $0.data)?.width } == [1280, 320])
    // Three seconds in which something moves all the time.
    for _ in 0..<90 {
      lab.desk.shown(1)
      lab.desk.shown(2)
      lab.screen?.change()
      await lab.looks(1)
    }
    let large = lab.pictures.filter { $0.look == 1 }.count
    #expect((10...32).contains(large), "\(large)")
    #expect(lab.pictures.filter { $0.look == 2 }.count == 1)
  }

  @Test func anotherSizeAndAWishForAWholeOneBringAPictureOfAStillScreen() async {
    _ = await lab.show(1, edge: 1280)
    await lab.eventually { lab.pictures.count == 1 }
    lab.desk.shown(1)
    _ = await lab.show(1, edge: 640)
    await lab.inTime { lab.pictures.count == 2 }
    #expect(size(of: lab.pictures[1].data)?.width == 640)
    lab.desk.shown(1)
    #expect(await lab.ask(.again(look: 1)) == .done)
    await lab.inTime { lab.pictures.count == 3 }
    #expect(lab.pictures[2].data == lab.pictures[1].data)
    #expect(await lab.ask(.again(look: 7)) == .refused(.notFound))
  }

  @Test func withNobodyWhoLooksNothingIsDrawnAndTheWindowGoes() async {
    #expect(lab.machine.screens.isEmpty, "nor is there a window before")
    _ = await lab.show()
    await lab.eventually { lab.pictures.count == 1 }
    #expect(await lab.ask(.hide(look: 1)) == .done)
    let draws = lab.screen?.draws
    lab.screen?.change()
    await lab.looks(30)
    #expect(lab.screen?.draws == draws && lab.screen?.isClosed == false)
    await lab.inTime { lab.screen?.isClosed == true }
    #expect(lab.clock.sleepers == 0, "nobody looks any more")
    _ = await lab.show(2)
    await lab.inTime { lab.pictures.last?.look == 2 }
    #expect(lab.machine.screens.count == 2)
  }

  @Test func withoutAWindowThereIsNoView() async {
    lab.machine.hasScreen = false
    #expect(await lab.show() == .refused(.unsupported))
    #expect(await lab.ask(.touch(.text("a"))) == .refused(.unsupported))
  }

  @Test func whoIsInFrontComesFromInsideAndOneThatIsSilentHoldsNoPictureUp() async {
    lab.machine.inside = { $0 == .front ? .front(app: "Notes", isSecret: true) : nil }
    _ = await lab.show()
    await lab.inTime { lab.pictures.count == 1 }
    #expect(lab.pictures[0].app == "Notes" && lab.pictures[0].isSecret == true)
    lab.machine.inside = { _ in nil }
    lab.desk.shown(1)
    lab.screen?.change()
    await lab.inTime { lab.pictures.count == 2 }
    #expect(lab.pictures[1].app == nil && lab.pictures[1].isSecret == nil, "not the last word")
    let calls = lab.machine.desks.count
    lab.desk.shown(1)
    lab.screen?.change()
    await lab.inTime { lab.pictures.count == 3 }
    #expect(lab.machine.desks.count == calls, "it is not asked for each picture")
  }

  /// The half second is for all of it: the connection, the first word and the answer.
  @Test func aConnectionThatDoesNotComeHoldsNoPictureUpAndIsClosedWhenItComesLate() async {
    let held = AsyncStream<Void>.makeStream()
    lab.machine.whileCalling = { for await _ in held.stream {} }
    lab.machine.inside = { _ in .front(app: "Notes", isSecret: false) }
    _ = await lab.show()
    await lab.eventually { lab.clock.waits(GuestDesk.frontWithin) }
    #expect(lab.pictures.isEmpty)
    lab.clock.advance(GuestDesk.frontWithin)
    await lab.eventually { lab.pictures.count == 1 }
    #expect(lab.pictures.first?.app == nil && lab.pictures.first?.isSecret == nil)
    held.continuation.finish()
    await lab.eventually { lab.machine.desks.first?.ended != nil }
    #expect(lab.machine.written.isEmpty)
  }

  @Test func aViewOfWhichNoPictureCanBeMadeSaysSoAndAStillOneDoesNot() async {
    _ = await lab.show()
    await lab.inTime { lab.pictures.count == 1 }
    lab.desk.shown(1)
    await lab.looks(400)
    #expect(await lab.show() == .done && lab.pictures.count == 1, "it stands still")
    lab.screen?.isBlank = true
    lab.screen?.change()
    await lab.looks(100)
    #expect(await lab.show() == .done, "that may pass")
    await lab.looks(300)
    #expect(await lab.show() == .refused(.timeout))
    lab.screen?.isBlank = false
    await lab.inTime { lab.pictures.count == 2 }
    #expect(await lab.show() == .done)
  }

  // MARK: The hands

  @Test func aTextIsKeysAndABreakNeverSends() async {
    #expect(await lab.ask(.touch(.text("aB\n?"))) == .done)
    let shift = { (isDown: Bool) in ScreenStep.modifier(56, isDown ? .shift : []) }
    func press(_ code: UInt16, _ text: String, _ with: Modifiers) -> [ScreenStep] {
      [true, false].map { .key(code, isDown: $0, text: text, with) }
    }
    let wanted: [ScreenStep] =
      press(0, "a", []) + [shift(true)] + press(11, "B", .shift) + [shift(false), shift(true)]
      + press(36, "\r", .shift) + [shift(false), shift(true)] + press(44, "?", .shift)
      + [shift(false)]
    #expect(lab.screen?.steps == wanted)
  }

  @Test func aCharacterWithoutAKeyGoesInsideWholeOrNotAtAll() async {
    #expect(await lab.ask(.touch(.text("Grüße"))) == .refused(.unsupported))
    #expect(lab.screen?.steps.isEmpty == true, "not the half of it")
    let typed = Kept<[String]>([])
    lab.machine.inside = {
      if case .type(let text) = $0 { typed.value.append(text) }
      return .done
    }
    #expect(await lab.ask(.touch(.text("Grüße"))) == .done)
    #expect(typed.value == ["Grüße"] && lab.screen?.steps.isEmpty == true)
  }

  /// The end of the connection is what stops the one who types inside.
  @Test func whoeverTakesTheHandsAwayEndsTheTypingInside() async throws {
    let desk = lab.desk!
    let ways: [(String, @MainActor () -> Void)] = [
      ("a release", { desk.take(.releaseAll) { _ in } }),
      ("a take", { desk.take(.freeze(gen: 1, isFrozen: true)) { _ in } }),
      ("a hand-back", { desk.take(.freeze(gen: 2, isFrozen: false)) { _ in } }),
      ("a rest", { desk.rest() }),
    ]
    lab.machine.inside = { if case .taken = $0 { .done } else { nil } }
    let typing = InsideAsk.type("Grüße")
    for (index, (name, end)) in ways.enumerated() {
      #expect(await lab.ask(.touch(.key(code: "MetaLeft", isDown: true))) == .done)
      let text = Task { await lab.ask(.touch(.text("Grüße"))) }
      await lab.eventually { lab.machine.lines(for: typing).count == index + 1 }
      let line = try #require(lab.machine.lines(for: typing).last)
      #expect(lab.screen?.steps.last == .modifier(55, []), "nothing is held while it types")
      end()
      #expect(await text.value == .refused(.conflict), "\(name)")
      await lab.eventually { line.ended != nil }
    }
  }

  @Test func whatIsHeldIsLetGoAndALongTextIsCutShort() async {
    let at = ScreenPoint(x: 10, y: 20)
    #expect(
      await lab.ask(.touch(.pointer(phase: .down, x: 10, y: 20, button: .left))) == .done)
    #expect(await lab.ask(.touch(.key(code: "ShiftLeft", isDown: true))) == .done)
    #expect(await lab.ask(.touch(.key(code: "KeyA", isDown: true))) == .done)
    #expect(
      lab.screen?.steps == [
        .move(at, holding: nil), .button(.left, isDown: true, at), .modifier(56, .shift),
        .key(0, isDown: true, text: "a", .shift),
      ])
    #expect(await lab.ask(.releaseAll) == .done)
    #expect(
      lab.screen?.steps.suffix(3) == [
        .key(0, isDown: false, text: "", .shift), .modifier(56, []),
        .button(.left, isDown: false, at),
      ])
    let count = lab.screen?.steps.count ?? 0
    #expect(await lab.ask(.releaseAll) == .done)
    #expect(lab.screen?.steps.count == count, "nothing is held any more")

    let text = Task { await lab.ask(.touch(.text(String(repeating: "a", count: 100)))) }
    await lab.eventually { lab.clock.waits(GuestDesk.stepPause) }
    let next = Task { await lab.ask(.touch(.text("b"))) }
    await Task.yield()
    _ = await lab.ask(.releaseAll)
    lab.clock.advance(1)
    #expect(await text.value == .refused(.conflict))
    #expect(await next.value == .refused(.conflict), "what waited behind it is not typed either")
    #expect(lab.screen?.steps.count == count + GuestDesk.stepsAtOnce)
  }

  @Test func anInputThatIsNoneDoesNothing() async {
    for touch in [
      Touch.pointer(phase: .move, x: 1441, y: 0, button: .left),
      .scroll(x: -1, y: 0, dx: 0, dy: 1), .key(code: "KeyÄ", isDown: true),
      .key(code: "MediaPlay", isDown: true),
    ] { #expect(await lab.ask(.touch(touch)) == .refused(.invalid), "\(touch)") }
    #expect(await lab.ask(.touch(.key(code: "Enter", isDown: false))) == .done)
    #expect(lab.screen?.steps.isEmpty == true, "it was not down")
  }

  /// Each key that the app of the phone has.
  @Test func theKeysOfTheAppAreKnown() async {
    for name in [
      "Tab", "Escape", "Enter", "Backspace", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown",
      "BrowserBack", "Delete", "Home", "End", "PageUp", "PageDown", "ShiftLeft", "Digit7",
      "Period", "MetaRight",
    ] {
      #expect(await lab.ask(.touch(.key(code: name, isDown: true))) == .done, "\(name)")
      #expect(await lab.ask(.touch(.key(code: name, isDown: false))) == .done, "\(name)")
    }
    #expect(
      lab.screen?.steps.contains(.key(33, isDown: true, text: "[", .command)) == true)
  }

  @Test func thePointerIsBesideThePicture() async {
    _ = await lab.ask(.touch(.pointer(phase: .move, x: 7, y: 9, button: .left)))
    _ = await lab.show()
    await lab.inTime { lab.pictures.count == 1 }
    #expect(lab.pictures[0].x == 7 && lab.pictures[0].y == 9)
  }

  // MARK: What only a program inside does

  /// Another program of the guest has taken the port. It would get what the owner types, and could say that nothing is left.
  @Test func whoeverListensThereWithoutTheValueGetsNothingAndIsNotBelieved() async {
    lab.machine.inside = {
      $0 == .front
        ? .front(app: "Notes", isSecret: false) : .left(isSecret: false, hasOwnerApps: false)
    }
    lab.desk.trust(nil)
    #expect(await lab.ask(.inside(.left)) == .refused(.unsupported))
    #expect(await lab.ask(.touch(.text("Grüße"))) == .refused(.unsupported))
    #expect(lab.machine.desks.isEmpty, "nobody is connected to before the helper has said so")

    lab.desk.trust(FakeMachine.value)
    lab.machine.shows = String(repeating: "0", count: 64)
    #expect(await lab.ask(.inside(.left)) == .refused(.unsupported))
    #expect(await lab.ask(.touch(.text("Grüße"))) == .refused(.unsupported))
    #expect(await lab.ask(.file(number: 1, ask: .open(name: "a"))) == .refused(.unsupported))
    _ = await lab.show()
    await lab.inTime { lab.pictures.count == 1 }
    #expect(lab.pictures[0].app == nil && lab.pictures[0].isSecret == nil)

    // One that waits for the host to speak first.
    lab.machine.shows = nil
    let silent = Task { await lab.ask(.touch(.text("Grüße"))) }
    await lab.eventually { lab.clock.waits(GuestDesk.insideWithin) }
    lab.clock.advance(GuestDesk.insideWithin)
    #expect(await silent.value == .refused(.unsupported))
    #expect(lab.machine.written.isEmpty, "\(lab.machine.written)")
  }

  @Test func anotherValueEndsWhatWasBegunUnderTheLast() async {
    lab.machine.inside = { if case .open = $0 { .done } else { nil } }
    #expect(await lab.ask(.file(number: 1, ask: .open(name: "a"))) == .done)
    let asked = Task { await lab.ask(.inside(.note)) }
    await lab.eventually { lab.machine.written.count == 2 }
    lab.desk.trust(FakeMachine.value)
    #expect(lab.machine.desks.allSatisfy { $0.ended == nil }, "the same one changes nothing")
    lab.desk.trust(nil)
    #expect(await asked.value == .refused(.conflict))
    #expect(await lab.ask(.file(number: 1, ask: .next)) == .refused(.conflict))
  }

  @Test func untilTheHelperAnswersThereItIsUnsupported() async {
    let asks: [InsideAsk] = [.left, .closeOwnerItems, .note, .files]
    for ask in asks { #expect(await lab.ask(.inside(ask)) == .refused(.unsupported)) }
    #expect(await lab.ask(.file(number: 1, ask: .open(name: "a"))) == .refused(.unsupported))
    lab.machine.inside = {
      $0 == .left ? .left(isSecret: false, hasOwnerApps: nil) : .front(app: "x", isSecret: nil)
    }
    #expect(await lab.ask(.inside(.left)) == .says(.left(isSecret: false, hasOwnerApps: nil)))
    #expect(await lab.ask(.inside(.note)) == .refused(.failed), "that is no answer to it")
    lab.machine.inside = { _ in nil }
    let before = lab.machine.lines(for: .left).count
    let silent = Task { await lab.ask(.inside(.left)) }
    // The connection and hello have the same timeout as the request.
    await lab.eventually {
      lab.machine.lines(for: .left).count > before && lab.clock.waits(GuestDesk.insideWithin)
    }
    lab.clock.advance(GuestDesk.insideWithin)
    #expect(await silent.value == .refused(.timeout))
  }

  @Test func aFileGoesInPiecesAndATakeCutsIt() async throws {
    let left = Kept([Data([1]), Data([2])])
    lab.machine.inside = {
      switch $0 {
      case .open: return .done
      case .next: return .piece(left.value.removeFirst(), isLast: left.value.isEmpty)
      default: return nil
      }
    }
    let next = DeskAsk.file(number: 4, ask: .next)
    #expect(await lab.ask(next) == .refused(.conflict), "nothing was opened")
    #expect(await lab.ask(.file(number: 4, ask: .open(name: "a"))) == .done)
    #expect(await lab.ask(next) == .says(.piece(Data([1]), isLast: false)))
    #expect(await lab.ask(next) == .says(.piece(Data([2]), isLast: true)))
    await lab.eventually { lab.machine.desks[0].ended != nil }
    #expect(await lab.ask(next) == .refused(.conflict), "it is over")

    // Nobody answers for the next piece, and the owner takes the Mac meanwhile.
    lab.machine.inside = {
      switch $0 {
      case .lay, .taken: .done
      default: nil
      }
    }
    let lay = InsideAsk.lay(name: "b", bytes: 2, sha256: "x")
    #expect(await lab.ask(.file(number: 5, ask: lay)) == .done)
    let first = try #require(lab.machine.lines(for: lay).last)
    let piece = Task { await lab.ask(.file(number: 5, ask: .piece(Data([1]), isLast: false))) }
    await lab.eventually { lab.clock.waits(GuestDesk.insideWithin) }
    #expect(await lab.ask(.freeze(gen: 3, isFrozen: true)) == .done)
    #expect(await piece.value == .refused(.conflict))
    await lab.eventually { first.ended != nil }
    #expect(await lab.ask(.file(number: 6, ask: lay)) == .refused(.conflict))
    // A word of before the take that came late lets nothing go.
    #expect(await lab.ask(.freeze(gen: 2, isFrozen: false)) == .refused(.conflict))
    #expect(await lab.ask(.file(number: 6, ask: lay)) == .refused(.conflict))
    for _ in 0..<2 { #expect(await lab.ask(.freeze(gen: 3, isFrozen: false)) == .done) }
    #expect(await lab.ask(.file(number: 6, ask: lay)) == .done)
    let second = try #require(lab.machine.lines(for: lay).last)
    #expect(first !== second)
    #expect(await lab.ask(.dropFile(number: 6)) == .done)
    await lab.eventually { second.ended != nil }
  }

  @Test func aRestLetsGoOfEverything() async {
    lab.machine.inside = { if case .open = $0 { .done } else { nil } }
    _ = await lab.show()
    _ = await lab.ask(.touch(.key(code: "KeyA", isDown: true)))
    #expect(await lab.ask(.file(number: 1, ask: .open(name: "a"))) == .done)
    let asked = Task { await lab.ask(.inside(.note)) }
    await lab.eventually { lab.clock.waits(GuestDesk.insideWithin) }
    lab.desk.rest()
    #expect(lab.screen?.steps.last == .key(0, isDown: false, text: "", []))
    #expect(lab.screen?.isClosed == true)
    #expect(await asked.value == .refused(.conflict))
    #expect(await lab.ask(.file(number: 1, ask: .next)) == .refused(.conflict))
    #expect(await lab.ask(.again(look: 1)) == .refused(.notFound))
  }

  // MARK: The hands of a bot

  private func button(_ label: String, _ states: [InsideElement.State] = []) -> InsideElement {
    InsideElement(
      ref: 3, role: "button", label: label, states: states, x: 100, y: 40, width: 60, height: 20)
  }
  private func press(_ label: String) -> BotAct {
    BotAct(
      target: .element(.init(sight: 1, ref: 3, role: "button", label: label)),
      doing: .click(.left, count: 1))
  }

  @Test func aStepOfTheBotGoesWhereTheThingIsNow() async {
    let now = button("Save")
    lab.machine.inside = {
      $0 == .aim(sight: 1, ref: 3)
        ? .aimed(InsideAim(element: now, app: "Notes", window: "Letter")) : nil
    }
    let answer = Kept<DeskAnswer?>(nil)
    lab.desk.take(.bot(gen: 0, ask: .act(press("Save")))) { answer.value = $0 }
    await lab.inTime { answer.value != nil }
    let done = answer.value
    #expect(done == .says(.aimed(InsideAim(element: now, app: "Notes", window: "Letter"))))
    let at = ScreenPoint(x: 130, y: 50)
    #expect(
      lab.screen?.steps == [
        .move(at, holding: nil), .button(.left, isDown: true, at),
        .button(.left, isDown: false, at),
      ])
  }

  @Test func anotherThingInItsPlaceIsNotPressed() async {
    let now = button("Delete")
    lab.machine.inside = { _ in .aimed(InsideAim(element: now, app: "Notes", window: "Letter")) }
    #expect(await lab.ask(.bot(gen: 0, ask: .act(press("Save")))) == .refused(.conflict))
    lab.machine.inside = { _ in .aimed(InsideAim(element: nil, app: "Notes", window: "Letter")) }
    #expect(await lab.ask(.bot(gen: 0, ask: .act(press("Save")))) == .refused(.conflict))
    #expect(lab.screen?.steps.isEmpty != false)
  }

  @Test func aTakeBetweenPressAndReleaseLiftsTheButtonOnce() async {
    let now = button("Save")
    lab.machine.inside = {
      if case .taken = $0 { return .done }
      return .aimed(InsideAim(element: now, app: "Notes", window: "Letter"))
    }
    let click = Task { await lab.ask(.bot(gen: 0, ask: .act(press("Save")))) }
    await lab.eventually { lab.clock.waits(GuestDesk.touchPause) }
    let at = ScreenPoint(x: 130, y: 50)
    #expect(lab.screen?.steps.last == .button(.left, isDown: true, at))
    #expect(await lab.ask(.freeze(gen: 1, isFrozen: true)) == .done)
    lab.clock.advance(GuestDesk.touchPause)
    guard case .refused(let why) = await click.value else {
      Issue.record("An interrupted click was confirmed")
      return
    }
    #expect(why.rawValue == "outcome_unknown")
    #expect(
      lab.screen?.steps == [
        .move(at, holding: nil), .button(.left, isDown: true, at),
        .button(.left, isDown: false, at),
      ])
  }

  @Test func aPointAndADropMustStillBelongToTheSameWindowAndControl() async {
    let save = button("Save")
    var end = button("Folder")
    end.x = 300
    end.ref = 4
    let app = InsideProgram(id: "example.notes", name: "Notes", isRunning: true)
    let seen = InsideSight(
      number: 1, app: app, window: "Letter", elements: [save, end], isCut: false)
    let point = BotAct.Target.point(x: 130, y: 50)
    let wrong = [
      InsideAim(element: save, app: "Other", window: "Letter"),
      InsideAim(element: save, app: "Notes", window: "Another"),
      InsideAim(element: button("Remove"), app: "Notes", window: "Letter"),
    ]
    for changed in wrong {
      for drag in [false, true] {
        lab.machine.inside = {
          switch $0 {
          case .sight: return .sight(seen)
          case .under(let x, _):
            if drag && x == 130 {
              return .aimed(InsideAim(element: save, app: "Notes", window: "Letter"))
            }
            return .aimed(changed)
          default: return nil
          }
        }
        #expect(await lab.ask(.bot(gen: 0, ask: .sight)) == .says(.sight(seen)))
        let act = BotAct(
          target: point, doing: drag ? .drag(toX: 330, toY: 50) : .click(.left, count: 1))
        let answer = Kept<DeskAnswer?>(nil)
        lab.desk.take(.bot(gen: 0, ask: .act(act))) { answer.value = $0 }
        await lab.inTime { answer.value != nil }
        #expect(answer.value == .refused(.conflict))
      }
    }
    #expect(lab.screen?.steps.isEmpty != false)
  }

  @Test func pictureOnlyClickChecksTheLocalPixels() async {
    let app = InsideProgram(id: "example.notes", name: "Notes", isRunning: true)
    let seen = InsideSight(number: 1, app: app, window: "Letter", elements: [], isCut: false)
    lab.machine.inside = {
      switch $0 {
      case .sight: return .sight(seen)
      case .under: return .aimed(InsideAim(element: nil, app: "Notes", window: "Letter"))
      default: return nil
      }
    }
    _ = await lab.show()
    _ = await lab.ask(.bot(gen: 0, ask: .sight))
    let act = BotAct(target: .point(x: 100, y: 100), doing: .click(.left, count: 1), sight: 1)
    for same in [true, false] {
      if !same { lab.screen?.change() }
      let answer = Kept<DeskAnswer?>(nil)
      lab.desk.take(.bot(gen: 0, ask: .act(act))) { answer.value = $0 }
      await lab.inTime { answer.value != nil }
      #expect((answer.value == .refused(.conflict)) == !same)
    }
    #expect(lab.screen?.steps.count == 3)
  }

  @Test func aMovedReferenceIsPressedWhereItIsNow() async {
    let app = InsideProgram(id: "example.notes", name: "Notes", isRunning: true)
    let seen = InsideSight(
      number: 1, app: app, window: "Letter", elements: [button("Save")], isCut: false)
    var moved = button("Save")
    moved.x += 200
    lab.machine.inside = { [moved] ask in
      if case .sight = ask { return .sight(seen) }
      return .aimed(InsideAim(element: moved, app: "Notes", window: "Letter"))
    }
    _ = await lab.ask(.bot(gen: 0, ask: .sight))
    let answer = Kept<DeskAnswer?>(nil)
    lab.desk.take(.bot(gen: 0, ask: .act(press("Save")))) { answer.value = $0 }
    await lab.inTime { answer.value != nil }
    #expect(lab.screen?.steps.last == .button(.left, isDown: false, ScreenPoint(x: 330, y: 50)))
  }

  @Test func approvalTravelsWithTheOnlyRequestAtInput() async throws {
    let app = InsideProgram(id: "example.notes", name: "Notes", isRunning: true)
    let buy = button("Buy", [.focused])
    let price = InsideElement(
      ref: 1, role: "text", label: "$10", x: 80, y: 60, width: 45, height: 18)
    let seen = InsideSight(
      number: 1, app: app, window: "Order", elements: [buy, price], isCut: false)
    let photo = InsideElement(
      ref: 2, role: "image", label: "", x: 200, y: 80, width: 96, height: 64)
    let form = InsideSight(
      number: 1, app: app, window: "Order", elements: [price, photo], isCut: false)
    let live = Kept(form)
    let aim = InsideAim(element: buy, app: "Notes", window: "Order")
    lab.machine.inside = { ask in
      switch ask {
      case .sight: return .sight(seen)
      case .front: return .front(app: "Notes", isSecret: false)
      case .confirm: return .sight(form)
      case .check(let action):
        #expect(action.approved == form)
        return .checked(live.value, aim)
      default: return .refused(.invalid)
      }
    }
    _ = await lab.ask(.bot(gen: 0, ask: .sight))
    let preview = await lab.ask(.bot(gen: 0, ask: .confirm(sight: 1, ref: 3)))
    guard case .says(.sight(let shown)) = preview, let digest = shown.regionDigest else {
      Issue.record("No content digest")
      return
    }
    var act = press("Buy")
    act.approved = form
    act.regionDigest = digest
    let before = lab.machine.written.count
    var changed = form
    changed.elements[0].label = "$100"
    live.value = changed
    #expect(await lab.ask(.bot(gen: 0, ask: .act(act))) == .refused(.conflict))
    live.value = form
    lab.screen?.caret = true
    #expect(await lab.ask(.bot(gen: 0, ask: .act(act))) == .says(.aimed(aim)))
    #expect(lab.machine.written.count == before + 2)
    #expect(lab.screen?.steps.count == 3)
    lab.screen?.change()
    let result = Kept<DeskAnswer?>(nil)
    lab.desk.take(.bot(gen: 0, ask: .act(act))) { result.value = $0 }
    await lab.inTime { result.value != nil }
    #expect(result.value == .refused(.conflict))
    #expect(lab.machine.written.count > before + 3)
    #expect(lab.screen?.steps.count == 3)
  }

  @Test func blinkingCaretRepeatsTheWholeCheckBeforeOneClick() async {
    let app = InsideProgram(id: "example.notes", name: "Notes", isRunning: true)
    let buy = button("Buy")
    let form = InsideSight(number: 1, app: app, window: "Order", elements: [buy], isCut: true)
    let aim = InsideAim(element: buy, app: "Notes", window: "Order")
    let checks = Kept(0)
    lab.machine.inside = { [weak lab] ask in
      switch ask {
      case .sight, .confirm: return .sight(form)
      case .front: return .front(app: "Notes", isSecret: false)
      case .check:
        checks.value += 1
        lab?.screen?.caret = checks.value == 1
        return .checked(form, aim)
      default: return .refused(.invalid)
      }
    }
    _ = await lab.ask(.bot(gen: 0, ask: .sight))
    let preview = await lab.ask(.bot(gen: 0, ask: .confirm(sight: 1, ref: 3)))
    guard case .says(.sight(let shown)) = preview, let digest = shown.regionDigest else {
      Issue.record("No region digest")
      return
    }
    var act = press("Buy")
    act.approved = form
    act.regionDigest = digest
    let result = Kept<DeskAnswer?>(nil)
    lab.desk.take(.bot(gen: 0, ask: .act(act))) { result.value = $0 }
    await lab.inTime { result.value != nil }
    #expect(result.value == .says(.aimed(aim)))
    #expect(checks.value == 2)
    #expect(lab.screen?.steps.count == 3)
  }

  @Test func tabDoesNotAuthorizeTheNextField() async {
    let app = InsideProgram(id: "example.notes", name: "Notes", isRunning: true)
    var field = button("Body", [.focused, .editable])
    field.role = "text area"
    let seen = InsideSight(number: 1, app: app, window: "Letter", elements: [field], isCut: false)
    let tabbed = Kept(false)
    lab.machine.inside = { [field] ask in
      switch ask {
      case .sight: return .sight(seen)
      case .front: return .front(app: "Notes", isSecret: false)
      case .focus:
        var now = field
        if tabbed.value { now.states = [.editable] }
        return .aimed(InsideAim(element: now, app: "Notes", window: "Letter"))
      default: return nil
      }
    }
    _ = await lab.ask(.bot(gen: 0, ask: .sight))
    let key = BotAct(target: nil, doing: .keys(["Tab"]))
    let result = Kept<DeskAnswer?>(nil)
    lab.desk.take(.bot(gen: 0, ask: .act(key))) { result.value = $0 }
    await lab.inTime { result.value != nil }
    #expect(result.value == .done)
    tabbed.value = true
    let before = lab.screen?.steps
    let rest = BotAct(target: nil, doing: .text("wrong field", replaces: false))
    #expect(await lab.ask(.bot(gen: 0, ask: .act(rest))) == .refused(.conflict))
    #expect(lab.screen?.steps == before)
  }

  @Test func aShortcutChecksFocusAndTypingCannotClickAButton() async {
    let save = button("Save")
    lab.machine.inside = { _ in .aimed(InsideAim(element: save, app: "Notes", window: "Letter")) }
    for doing in [BotAct.Doing.keys(["MetaLeft", "KeyS"]), .text("hi", replaces: false)] {
      var act = press("Save")
      act.doing = doing
      let answer = Kept<DeskAnswer?>(nil)
      lab.desk.take(.bot(gen: 0, ask: .act(act))) { answer.value = $0 }
      await lab.inTime { answer.value != nil }
      #expect(answer.value == .refused(.conflict))
    }
    #expect(lab.screen?.steps.isEmpty != false)
  }

  @Test func aPauseInTextNeverLeavesAKeyOrShiftDown() async {
    #expect(await lab.ask(.touch(.key(code: "MetaLeft", isDown: true))) == .done)
    let text = Task { await lab.ask(.touch(.text(String(repeating: "A", count: 100)))) }
    await lab.eventually { lab.clock.waits(GuestDesk.stepPause) }
    _ = await lab.ask(.releaseAll)
    lab.clock.advance(1)
    #expect(await text.value == .refused(.conflict))
    var down = Set<UInt16>()
    var flags: Modifiers = []
    for step in lab.screen?.steps ?? [] {
      switch step {
      case .key(let code, let isDown, _, _):
        if isDown { down.insert(code) } else { down.remove(code) }
      case .modifier(_, let now): flags = now
      default: break
      }
    }
    #expect(down.isEmpty && flags.isEmpty)
  }

  @Test func longUnicodeTextWaitsForEachPart() async {
    let parts = Kept<[String]>([])
    lab.machine.inside = {
      guard case .type(let piece) = $0 else { return nil }
      parts.value.append(piece)
      return .done
    }
    let text = String(repeating: "é", count: 4000)
    #expect(await lab.ask(.touch(.text(text))) == .done)
    #expect(parts.value.joined() == text)
    #expect(parts.value.count > 1)
    #expect(parts.value.allSatisfy { $0.count <= 512 })
  }

  @Test func aPasswordIsNeverTypedByTheBot() async {
    var field = button("Password", [.secret])
    field.role = "password field"
    let named = BotAct.Target.element(
      .init(sight: 1, ref: 3, role: "password field", label: "Password"))
    lab.machine.inside = { [field] in
      $0 == .front
        ? .front(app: "Notes", isSecret: true)
        : .aimed(InsideAim(element: field, app: "Notes", window: "Sign in"))
    }
    for target in [named, nil] {
      let act = BotAct(target: target, doing: .text("made up", replaces: false))
      #expect(await lab.ask(.bot(gen: 0, ask: .act(act))) == .refused(.secret))
    }
    #expect(lab.screen?.steps.isEmpty != false)
  }

  /// The hand of the owner always wins, also over what is on its way.
  @Test func aTakeEndsTheStepOfTheBotAndNoneGoesInUntilItIsGivenBack() async {
    lab.machine.inside = { _ in nil }
    let act = press("Save")
    let step = Task { await lab.ask(.bot(gen: 0, ask: .act(act))) }
    await lab.eventually { lab.machine.written.count == 1 }
    #expect(await lab.ask(.freeze(gen: 1, isFrozen: true)) == .done)
    #expect(await step.value == .refused(.conflict))
    for ask in [BotAsk.sight, .programs, .launch(id: "com.example.notes"), .act(act)] {
      #expect(await lab.ask(.bot(gen: 1, ask: ask)) == .refused(.conflict))
    }
    #expect(await lab.ask(.freeze(gen: 2, isFrozen: false)) == .done)
    let sight = InsideSight(number: 2, app: nil, window: "", elements: [], isCut: false)
    lab.machine.inside = { $0 == .sight ? .sight(sight) : nil }
    #expect(await lab.ask(.bot(gen: 1, ask: .sight)) == .refused(.conflict), "from before")
    #expect(await lab.ask(.bot(gen: 2, ask: .sight)) == .says(.sight(sight)))
    #expect(lab.screen?.steps.isEmpty != false)
  }
}
