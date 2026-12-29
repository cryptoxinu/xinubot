import Darwin
import Foundation
import HelperTestSupport
import Synchronization
import Testing

@testable import GuestCore
@testable import MacCore

private final class FakeSystem: GuestSystem {
  struct State {
    var clock = 5
    var session = (isSignedIn: false, hasDesktop: false)
    var shutDowns = 0
    var replaced = 0
  }
  let state = Mutex(State())
  let os = "27.1.0"
  func now() -> Int { state.withLock { $0.clock } }
  func setClock(_ clock: Int) { state.withLock { $0.clock = clock } }
  func session() -> (isSignedIn: Bool, hasDesktop: Bool) { state.withLock { $0.session } }
  func inside() -> Inside? { Inside(level: .normal, swap: 1, diskFree: 2) }
  func shutDown() { state.withLock { $0.shutDowns += 1 } }
  func replaceHelper() { state.withLock { $0.replaced += 1 } }
}

/// The host's end of the link: what it says, and the next word that it hears.
private final class Host: Sendable {
  let end: Int32
  init(_ end: Int32) { self.end = end }
  deinit { close(end) }
  func says(_ word: HostWord) throws { try says(JSONEncoder().encode(word)) }
  func says(_ line: Data) { _ = Wire.send(line + [10], to: end) }
  func hears() async throws -> GuestWord {
    let line = await aside { [self] in
      Wire.wait(end, seconds: 20)
      var (line, one) = (Data(), UInt8(0))
      while read(end, &one, 1) == 1, one != 10 { line.append(one) }
      return line
    }
    return try #require(GuestWord(line: line), "\(String(decoding: line, as: UTF8.self))")
  }
  /// The other side has ended it.
  func isOver() async -> Bool {
    await aside { [self] in
      Wire.wait(end, seconds: 20)
      var one: UInt8 = 0
      return read(end, &one, 1) == 0
    }
  }
}

@Suite("guest.helper", .timeLimit(.minutes(1))) struct GuestHelperTests {
  private let system = FakeSystem()
  private let clock = TestClock()
  private let asked = Asked()
  private let helper: GuestHelper

  private final class Asked: Sendable { let count = Mutex(0) }

  init() {
    helper = GuestHelper(system: system, clock: clock) { [asked] in
      asked.count.withLock { $0 += 1 }
      return asked.count.withLock { $0 } > 1
    }
  }

  private func meets() -> Host {
    let ends = pair()
    Task { [helper] in await helper.serve(ends.guest) }
    return Host(ends.host)
  }

  @Test("the desktop alone never starts the second account")
  func workWaits() async throws {
    final class Door: WorkDoor {
      let value = Mutex<String?>(nil)
      var shown: String? { value.withLock { $0 } }
      func show(_ value: String) { self.value.withLock { $0 = value } }
    }
    let door = Door()
    let guest = GuestHelper(system: system, clock: clock, work: door)
    let ends = pair()
    Task { await guest.serve(ends.guest) }
    let host = Host(ends.host)
    let desk = DeskValue.new()
    try host.says(HostWord(desk: desk))
    try host.says(HostWord(now: 10))
    #expect(try await host.hears().work == nil)
    host.says(Data("{\"desk\":\"\(desk)\",\"work\":true}".utf8))
    try host.says(HostWord(now: 11))
    #expect(try await host.hears().work == WorkValue.of(desk))
  }

  @Test("the clock is set from the host before the first word, and the word says so")
  func setsTheClock() async throws {
    let host = meets()
    try host.says(HostWord(now: 1_800_000_000_000))
    let word = try await host.hears()
    #expect(word.now == 1_800_000_000_000 && word.os == "27.1.0" && !word.isSignedIn)
    #expect(word.helper == GuestHelper.version)
    #expect(word.inside == Inside(level: .normal, swap: 1, diskFree: 2))
  }

  @Test("it says at once that the desktop stands, and otherwise a word each minute")
  func watches() async throws {
    let host = meets()
    try host.says(HostWord(now: 7))
    _ = try await host.hears()
    let watching = Task { [helper] in await helper.watch() }
    func pass(_ looks: Int) async {
      for _ in 0..<looks {
        await until { [clock] in clock.waits(GuestHelper.lookEvery) }
        clock.advance(GuestHelper.lookEvery)
      }
      await until { [clock] in clock.waits(GuestHelper.lookEvery) }
    }
    system.state.withLock {
      $0.session = (true, true)
      $0.clock = 8
    }
    await pass(1)
    let word = try await host.hears()
    #expect(word.hasDesktop && word.now == 8)
    system.state.withLock { $0.clock = 9 }
    await pass(GuestHelper.looks - 1)
    var none = pollfd(fd: host.end, events: Int16(POLLIN), revents: 0)
    #expect(poll(&none, 1, 0) == 0, "nothing has changed")
    await pass(1)
    #expect(try await host.hears().now == 9)
    watching.cancel()
  }

  @Test("it asks for the way out until it is answered, shuts down when told, and nothing else")
  func obeys() async throws {
    let host = meets()
    host.says(Data("run this".utf8))
    host.says(Data(#"{"run":"this"}"#.utf8))
    try host.says(HostWord(way: true))
    await until { [asked] in asked.count.withLock { $0 } == 2 }
    #expect(system.state.withLock { $0.shutDowns } == 0)
    try host.says(HostWord(stop: true))
    await until { [system] in system.state.withLock { $0.shutDowns } == 1 }
    #expect(system.state.withLock { $0.clock } == 5)
    #expect(asked.count.withLock { $0 } == 2, "it was answered")
  }

  @Test("one bounded replacement sequence allows the disk to mount late")
  func replaces() async throws {
    let host = meets()
    for kit in [GuestHelper.version, "7", "7", "8"] {
      try host.says(HostWord(kit: kit))
      // Its answer says that the word before was read.
      try host.says(HostWord(now: 7))
      _ = try await host.hears()
      #expect(system.state.withLock { $0.replaced } == (kit == GuestHelper.version ? 0 : 1))
    }
    for expected in 2...GuestHelper.replacementLimit {
      await until { [clock] in clock.waits(GuestHelper.retryAfter) }
      clock.advance(GuestHelper.retryAfter)
      await until { [system] in system.state.withLock { $0.replaced } == expected }
    }
    try host.says(HostWord(kit: "7"))
    try host.says(HostWord(now: 8))
    _ = try await host.hears()
    #expect(!clock.waits(GuestHelper.retryAfter))
    #expect(system.state.withLock { $0.replaced } == GuestHelper.replacementLimit)
  }

  @Test("replacement resumes after a disconnect with only the remaining attempts")
  func resumesReplacement() async throws {
    let ends = pair()
    let serving = Task { [helper] in await helper.serve(ends.guest) }
    let first = Host(ends.host)
    try first.says(HostWord(kit: "other"))
    await until { [clock] in clock.waits(GuestHelper.retryAfter) }
    #expect(shutdown(first.end, SHUT_RDWR) == 0)
    await serving.value
    #expect(clock.sleepers == 0)
    clock.advance(GuestHelper.retryAfter)
    #expect(system.state.withLock { $0.replaced } == 1)

    let next = meets()
    try next.says(HostWord(kit: "other"))
    try next.says(HostWord(now: 7))
    _ = try await next.hears()
    #expect(system.state.withLock { $0.replaced } == 1)
    for expected in 2...GuestHelper.replacementLimit {
      await until { [clock] in clock.waits(GuestHelper.retryAfter) }
      clock.advance(GuestHelper.retryAfter)
      await until { [system] in system.state.withLock { $0.replaced } == expected }
    }
    try next.says(HostWord(now: 8))
    _ = try await next.hears()
    #expect(clock.sleepers == 0)
  }

  @Test("the newest connection counts, and a line that is too long ends one")
  func newest() async throws {
    let old = meets()
    try old.says(HostWord(now: 7))
    _ = try await old.hears()
    let new = meets()
    try new.says(HostWord(now: 8))
    #expect(try await new.hears().now == 8)
    #expect(await old.isOver())
    new.says(Data(repeating: 32, count: GuestWord.longest + 1))
    #expect(await new.isOver())
  }
}

@Suite("guest.passage") struct PassageTests {
  @Test("every connection to the port goes to the host as it is, and only its page is an answer")
  func passes() throws {
    #expect(try asks(answer: "HTTP/1.1 200 OK"))
    #expect(try !asks(answer: "HTTP/1.1 407 Proxy Authentication Required"))
    #expect(try !asks(answer: "HTTP"))
  }

  private func asks(answer: String) throws -> Bool {
    let far = Mutex<[Int32]>([])
    let passage = Passage {
      let ends = pair()
      far.withLock { $0.append(ends.host) }
      return ends.guest
    }
    let port = try #require(passage.stand(at: 0))
    let host = Thread {
      while far.withLock({ $0.isEmpty }) { usleep(1000) }
      let end = far.withLock { $0[0] }
      var chunk = [UInt8](repeating: 0, count: 4096)
      let count = read(end, &chunk, chunk.count)
      let isPage = String(decoding: chunk[..<max(count, 0)], as: UTF8.self)
        .hasPrefix("GET http://prime.test/ HTTP/1.1\r\n")
      if isPage { say("\(answer)\r\n\r\n", to: end) }
      close(end)
    }
    host.start()
    return Passage.ask(port: port)
  }

  @Test("while the host does not answer, a program is turned away at once")
  func nobody() throws {
    let port = try #require(Passage { nil }.stand(at: 0))
    #expect(!Passage.ask(port: port))
  }
}

@Suite("guest.system") struct ThisGuestTests {
  @Test("what it reads of the Mac it runs on is a word that the host takes")
  func reads() throws {
    let system = ThisGuest()
    let session = system.session()
    let word = GuestWord(
      helper: GuestHelper.version, os: system.os, isSignedIn: session.isSignedIn,
      hasDesktop: session.hasDesktop, now: system.now(), inside: system.inside())
    #expect(word.inside != nil)
    #expect(GuestWord(line: try JSONEncoder().encode(word)) == word)
    #expect(abs(word.now - Int(Date().timeIntervalSince1970 * 1000)) < 2000)
  }

  @Test("a helper of another hand is not taken, and the one that is there stays")
  func signature() throws {
    let scratch = try Scratch()
    let (new, old) = (scratch.url.appending(path: "new"), scratch.url.appending(path: "old"))
    try Data("this one".utf8).write(to: old)
    for other in [URL(filePath: "/bin/ls"), scratch.url.appending(path: "none")] {
      #expect(!HelperChange(of: other, to: old, beside: new).make())
      #expect(try Data(contentsOf: old) == Data("this one".utf8))
      #expect(!FileManager.default.fileExists(atPath: new.path()))
    }
    try Data("no program".utf8).write(to: scratch.url.appending(path: "text"))
    #expect(!HelperChange(of: scratch.url.appending(path: "text"), to: old, beside: new).make())
  }

  @Test("a helper of the same hand takes the place of the one that is there")
  func sameHand() throws {
    let scratch = try Scratch()
    let (new, old) = (scratch.url.appending(path: "new"), scratch.url.appending(path: "old"))
    try Data("this one".utf8).write(to: old)
    let ls = URL(filePath: "/bin/ls")
    let rule = try #require(HelperChange.rule(of: ls))
    #expect(HelperChange(of: ls, to: old, beside: new, rule: rule).make())
    #expect(try Data(contentsOf: old) == Data(contentsOf: ls))
    #expect(FileManager.default.isExecutableFile(atPath: old.path()))
  }
}
