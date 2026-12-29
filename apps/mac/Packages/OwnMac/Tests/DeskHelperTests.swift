import CoreGraphics
import Darwin
import Foundation
import HelperTestSupport
import Synchronization
import Testing

@testable import GuestCore
@testable import MacCore

private final class FakeDesk: DeskSystem {
  struct State {
    var running: [RunningProgram] = []
    var typed = ""
    var field: InsideElement?
    var hit: InsideElement?
    var quits = true
    var launched: [String] = []
  }
  let state = Mutex(State())
  func front() -> String? { "Notes" }
  func isSecret() -> Bool { false }
  func running() -> [RunningProgram] { state.withLock { $0.running } }
  func quit(_ programs: [RunningProgram]) -> Bool {
    state.withLock { state in
      if state.quits { state.running.removeAll { programs.contains($0) } }
      return state.quits
    }
  }
  func canType() -> Bool { true }
  func type(_ letter: Character) { state.withLock { $0.typed.append(letter) } }
  func sight() throws(DeskFault) -> InsideSight { throw .permission }
  func confirmation(sight: Int, ref: Int?) throws(DeskFault) -> InsideSight {
    throw .permission
  }
  func aim(sight: Int, ref: Int) throws(DeskFault) -> InsideAim {
    guard var field = state.withLock({ $0.field }) else { throw .notFound }
    if state.withLock({ $0.typed.count >= 32 }) { field.states.removeAll { $0 == .focused } }
    return InsideAim(element: field, app: "Notes", window: "Letter")
  }
  func under(x: Double, y: Double) throws(DeskFault) -> InsideAim {
    InsideAim(element: state.withLock { $0.hit }, app: "Notes", window: "Letter")
  }
  func programs() -> [InsideProgram] { [] }
  func launch(_ id: String) throws(DeskFault) { state.withLock { $0.launched.append(id) } }
}

/// The host's end of one connection to the desk.
private final class Caller: Sendable {
  let end: Int32
  init(_ helper: DeskHelper) {
    let ends = pair()
    helper.serve(ends.guest)
    end = ends.host
  }
  deinit { close(end) }

  func line() async -> Data? {
    await aside { [self] in
      Wire.wait(end, seconds: 20)
      var (line, one) = (Data(), UInt8(0))
      while read(end, &one, 1) == 1 {
        if one == 10 { return line }
        line.append(one)
      }
      return nil
    }
  }
  func ask(_ ask: InsideAsk) async throws -> InsideSays {
    _ = Wire.send(try JSONEncoder().encode(ask) + [10], to: end)
    return try JSONDecoder().decode(InsideSays.self, from: try #require(await line()))
  }
}

private let shown = String(repeating: "5e", count: 32)

@Suite("guest.desk", .timeLimit(.minutes(1))) struct DeskHelperTests {
  private let system = FakeDesk()
  private let home: URL
  private let helper: DeskHelper

  init() throws {
    home = FileManager.default.temporaryDirectory.appending(path: "desk-\(UUID().uuidString)")
    let folder = DeskFolder(home: home)
    folder.prepare()
    helper = DeskHelper(system: system, folder: folder)
  }
  @Test func scrolledDocumentShowsOnlyVisibleRange() {
    defer { clear() }
    let lower = "The lower paragraph" as NSString
    let whole = (String(repeating: "Top ", count: 4000) + (lower as String)) as NSString
    #expect(
      AXNode.fieldValue(full: false, visible: { lower }, whole: { whole }) as? NSString == lower)
    #expect(AXNode.fieldValue(full: false, visible: { nil }, whole: { whole }) == nil)
    #expect(
      AXNode.fieldValue(full: true, visible: { lower }, whole: { whole }) as? NSString == whole)
  }

  @Test func typingStopsAtTheFirstPieceAfterFocusMoves() async throws {
    defer { clear() }
    helper.take(shown)
    let caller = Caller(helper)
    _ = try #require(await caller.line())
    system.state.withLock {
      $0.field = InsideElement(
        ref: 3, role: "field", label: "To", states: [.focused, .editable], x: 10, y: 10, width: 100,
        height: 20)
    }
    let until = Int(Date.now.timeIntervalSince1970 * 1000) + 4000
    let wire =
      #"{"write":{"text":"\#(String(repeating:"a",count:96))","until":\#(until),"field":{"sight":2,"ref":3,"role":"field","label":"To"}}}"#
    let ask = try JSONDecoder().decode(InsideAsk.self, from: Data(wire.utf8))
    #expect(try await caller.ask(ask) == .written(32))
    #expect(system.state.withLock { $0.typed.count } == 32)
  }

  @Test func aFocusedButtonUnderAnOverlayIsNotAMouseTarget() async throws {
    defer { clear() }
    helper.take(shown)
    let caller = Caller(helper)
    _ = try #require(await caller.line())
    let button = InsideElement(
      ref: 3, role: "button", label: "Pay", states: [.focused], x: 10, y: 10, width: 100, height: 20
    )
    system.state.withLock { $0.field = button }
    #expect(try await caller.ask(.aim(sight: 2, ref: 3)) == .refused(.conflict))
    system.state.withLock { $0.hit = button }
    #expect(
      try await caller.ask(.aim(sight: 2, ref: 3))
        == .aimed(InsideAim(element: button, app: "Notes", window: "Letter")))
  }

  @Test func aCancelledWriteCanStillReportItsCount() async throws {
    defer { clear() }
    helper.take(shown)
    let caller = Caller(helper)
    _ = try #require(await caller.line())
    system.state.withLock {
      $0.field = InsideElement(
        ref: 3, role: "field", label: "To", states: [.focused, .editable], x: 10, y: 10, width: 100,
        height: 20)
    }
    let until = Int(Date.now.timeIntervalSince1970 * 1000) + 4000
    let wire =
      #"{"write":{"text":"\#(String(repeating:"e",count:512))","until":\#(until),"field":{"sight":2,"ref":3,"role":"field","label":"To"}}}"#
    let ask = try JSONDecoder().decode(InsideAsk.self, from: Data(wire.utf8))
    _ = Wire.send(try JSONEncoder().encode(ask) + [10], to: caller.end)
    shutdown(caller.end, SHUT_WR)
    let line = try #require(await caller.line())
    let answer = try JSONDecoder().decode(InsideSays.self, from: line)
    #expect(answer == .written(system.state.withLock { $0.typed.count }))
  }

  @Test func anExpiredTextReportsZeroAndTypesNothing() async throws {
    defer { clear() }
    helper.take(shown)
    let caller = Caller(helper)
    _ = try #require(await caller.line())
    let request = #"{"write":{"text":"hello","until":1}}"#
    let parsed = try? JSONDecoder().decode(InsideAsk.self, from: Data(request.utf8))
    let ask = try #require(parsed)
    let answer = try await caller.ask(ask)
    let json = String(decoding: try JSONEncoder().encode(answer), as: UTF8.self)
    #expect(json.contains("written") && json.contains("0"))
    #expect(system.state.withLock { $0.typed }.isEmpty)
  }
  private func clear() { try? FileManager.default.removeItem(at: home) }

  @Test("nobody is served before there is a value, and each connection shows it first")
  func value() async throws {
    defer { clear() }
    #expect(await Caller(helper).line() == nil)
    helper.take(shown)
    let caller = Caller(helper)
    let hello = try #require(await caller.line())
    #expect(try JSONDecoder().decode(InsideHello.self, from: hello).desk == shown)
    #expect(try await caller.ask(.front) == .front(app: "Notes", isSecret: false))
    helper.take(nil)
    #expect(await caller.line() == nil, "with the value the connection ends")
  }

  @Test("what the owner opened is told from what was open before, and can be closed")
  func ownersPrograms() async throws {
    defer { clear() }
    helper.take(shown)
    let caller = Caller(helper)
    _ = await caller.line()
    let (old, theirs) = (
      RunningProgram(process: 1, name: "Notes"), RunningProgram(process: 2, name: "Bank")
    )
    #expect(try await caller.ask(.closeOwnerItems) == .refused(.unsupported))
    system.state.withLock { $0.running = [old] }
    #expect(try await caller.ask(.taken(true)) == .done)
    #expect(try await caller.ask(.left) == .left(isSecret: false, hasOwnerApps: false))
    system.state.withLock { $0.running = [theirs, old] }
    #expect(try await caller.ask(.left) == .left(isSecret: false, hasOwnerApps: true))
    #expect(try await caller.ask(.note) == .apps(before: ["Notes"], after: ["Bank", "Notes"]))
    system.state.withLock { $0.quits = false }
    #expect(try await caller.ask(.closeOwnerItems) == .refused(.conflict))
    system.state.withLock { $0.quits = true }
    #expect(try await caller.ask(.closeOwnerItems) == .done)
    #expect(system.state.withLock { $0.running } == [old])
  }

  @Test("a text with something that cannot be typed is not typed at all")
  func types() async throws {
    defer { clear() }
    helper.take(shown)
    let caller = Caller(helper)
    _ = await caller.line()
    #expect(try await caller.ask(.type("Grüße\nan alle")) == .done)
    #expect(try await caller.ask(.type("a\u{1b}b")) == .refused(.unsupported))
    #expect(system.state.withLock { $0.typed } == "Grüße\nan alle")
    #expect(try await caller.ask(.sight) == .refused(.permission))
  }

  @Test("a file goes in whole or not at all, and no link is followed")
  func files() async throws {
    defer { clear() }
    helper.take(shown)
    let caller = Caller(helper)
    _ = await caller.line()
    let data = Data("milk".utf8)
    let place = home.appending(path: "Xinu")
    #expect(
      try await caller.ask(.lay(name: "list.txt", bytes: 4, sha256: Self.digest)) == .done)
    #expect(try await caller.ask(.piece(data, isLast: true)) == .done)
    #expect(try Data(contentsOf: place.appending(path: "list.txt")) == data)
    #expect(
      try await caller.ask(.lay(name: "list.txt", bytes: 4, sha256: "x")) == .refused(.conflict))
    #expect(try await caller.ask(.lay(name: "half.txt", bytes: 9, sha256: "x")) == .done)
    #expect(try await caller.ask(.piece(data, isLast: true)) != .done)
    try FileManager.default.createSymbolicLink(
      at: place.appending(path: "link"), withDestinationURL: URL(filePath: "/etc/hosts"))
    guard case .files(let all) = try await caller.ask(.files) else {
      Issue.record("no list")
      return
    }
    #expect(all.map(\.name).sorted() == ["link", "list.txt"])
    #expect(all.first { $0.name == "link" }?.kind == .link)
    #expect(try await caller.ask(.open(name: "link")) == .refused(.invalid))
    #expect(try await caller.ask(.open(name: "../secret")) == .refused(.invalid))
    #expect(try await caller.ask(.open(name: "list.txt")) == .done)
    #expect(try await caller.ask(.next) == .piece(data, isLast: true))
  }

  /// Of "milk".
  private static let digest = "8825e76530f87ff5c737b3254c6936bc0a90bba3a10a91bbba739268208d378a"
}

@Suite("guest.meeting", .timeLimit(.minutes(1))) struct DeskMeetingTests {
  private func newPath() -> String { "/tmp/xm-\(UUID().uuidString.prefix(8)).sock" }

  @Test("the desk gets each value, and root hears which one is shown by now")
  func gives() async throws {
    let path = newPath()
    defer { unlink(path) }
    let meeting = DeskMeeting(at: path, isOurs: { _ in true })
    try #require(meeting.stand())
    meeting.give(shown)
    let got = Mutex<[String?]>([])
    Thread.detachNewThread {
      _ = DeskMeeting.join(at: path, isRoot: { _ in true }) { value in
        got.withLock { $0.append(value) }
        return true
      }
    }
    var served = meeting.served.makeAsyncIterator()
    #expect(await served.next() == .some(shown))
    meeting.give(nil)
    #expect(await served.next() == .some(nil))
    #expect(got.withLock { $0 } == [shown, nil])
  }

  @Test("a stranger on either side hears and says nothing")
  func strangers() async throws {
    let path = newPath()
    defer { unlink(path) }
    let meeting = DeskMeeting(at: path, isOurs: { _ in false })
    try #require(meeting.stand())
    meeting.give(shown)
    let heard = Mutex(0)
    let isRoot = await aside {
      DeskMeeting.join(at: path, isRoot: { _ in true }) { _ in
        heard.withLock { $0 += 1 }
        return true
      }
    }
    #expect(isRoot && heard.withLock { $0 } == 0)
    let isOther = await aside { DeskMeeting.join(at: path, isRoot: { _ in false }) { _ in true } }
    #expect(!isOther)
  }
}

/// A window as macOS keeps it, without macOS.
private struct FakeNode: SeenNode {
  var about: SeenFacts
  var inside: [FakeNode] = []
  func facts() -> SeenFacts? { about }
  func children(of role: String) -> [FakeNode] { inside }

  static func at(
    _ role: String, _ title: String? = nil, value: String? = nil, subrole: String? = nil,
    _ frame: CGRect = CGRect(x: 10, y: 10, width: 80, height: 20), _ inside: [FakeNode] = []
  ) -> FakeNode {
    var facts = SeenFacts(role: role)
    (facts.title, facts.value, facts.subrole, facts.frame) = (title, value, subrole, frame)
    return FakeNode(about: facts, inside: inside)
  }
}

@Suite("guest.sight") struct SightReaderTests {
  private let screen = CGRect(x: 0, y: 0, width: 1440, height: 900)
  private func read(_ node: FakeNode) -> SightReader<FakeNode> {
    var reader = SightReader<FakeNode>(screen: screen)
    reader.read(node)
    return reader
  }

  @Test("layers that nobody can use are left out, and a button is named by the text in it")
  func names() {
    let whole = CGRect(x: 0, y: 0, width: 400, height: 300)
    let button = FakeNode.at("AXButton", nil, whole, [.at("AXStaticText", value: "Send  now")])
    let seen = read(.at("AXWindow", "Letter", whole, [.at("AXSplitGroup", nil, whole, [button])]))
    #expect(seen.elements.map(\.role) == ["button"])
    #expect(seen.elements.first?.label == "Send now" && seen.nodes.count == 1)
  }

  @Test("a password has no value, and what lies outside the window is not seen")
  func secrets() {
    let whole = CGRect(x: 0, y: 0, width: 400, height: 300)
    let below = CGRect(x: 10, y: 5000, width: 80, height: 20)
    let seen = read(
      .at(
        "AXWindow", "Sign in", whole,
        [
          .at("AXTextField", "Password", value: "abc", subrole: "AXSecureTextField"),
          .at("AXTextField", "Name", value: "Ada"), .at("AXButton", "Far", below),
        ]))
    #expect(seen.elements.map(\.label) == ["Password", "Name"])
    #expect(seen.elements[0].value == nil && seen.elements[0].states.contains(.secret))
    #expect(seen.elements[1].value == "Ada")
  }

  @Test("a window with too much in it is cut, and says so")
  func cuts() {
    let whole = CGRect(x: 0, y: 0, width: 400, height: 300)
    let many = (0..<InsideSight.mostElements + 5).map { FakeNode.at("AXButton", "\($0)") }
    let seen = read(.at("AXWindow", "Many", whole, many))
    #expect(seen.elements.count == InsideSight.mostElements && seen.isCut)
  }
}
