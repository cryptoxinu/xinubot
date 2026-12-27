import Foundation
import Testing
import XinuProtocol
import XinuStore

@testable import XinuSync

/// Apps and daemons of different ages (R-334).
@MainActor @Suite struct VersionTests {
  let daemon = FakeDaemon()

  @Test func theRangesHaveToMeet() {
    let own = ProtocolRange(min: 3, max: 5)
    #expect(own.tooOld(against: ProtocolRange(min: 5, max: 9)) == nil)
    #expect(own.tooOld(against: ProtocolRange(min: 1, max: 3)) == nil)
    #expect(own.tooOld(against: ProtocolRange(min: 6, max: 9)) == .app)
    #expect(own.tooOld(against: ProtocolRange(min: 1, max: 2)) == .daemon)
  }

  @Test func theGreetingNamesTheRange() async throws {
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    #expect(await daemon.ranges.hello == .own)
    #expect(await daemon.ranges.stream == .own)
    await workspace.close()
  }

  @Test(arguments: [LinkState.TooOld.app, .daemon])
  func whatIsHereStaysAndStopStillWorks(side: LinkState.TooOld) async throws {
    await daemon.add(thread: plainThread())
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    let own = ProtocolRange.own
    await daemon.turn {
      $0.range =
        side == .app
        ? ProtocolRange(min: own.max + 1, max: own.max + 2)
        : ProtocolRange(min: own.min - 2, max: own.min - 1)
      $0.cut()
    }
    try await eventually("it says which side") { workspace.link == .tooOld(side) }
    try await workspace.say("waits")
    let message = try #require(try await workspace.store.outbox().first)
    try await workspace.cancel(run: "run_1", in: thread)
    try await workspace.outbox.enqueue(
      Mutation(kind: .denial, route: "POST /actions/act_1/decision"))
    try await eventually("stop and no arrive") {
      let paths = await daemon.seen.map(\.path)
      return paths.contains("/runs/run_1/cancel") && paths.contains("/actions/act_1/decision")
    }
    // What was written stays here, and what was read before too.
    #expect(
      try await workspace.store.outbox().contains { $0.id == message.id && $0.state == .queued })
    #expect(await !daemon.seen.contains { $0.path.hasSuffix("/messages") })
    #expect(try await workspace.store.thread(thread, limit: 1).thread != nil)
    // The other side was updated.
    await daemon.turn { $0.range = own }
    try await eventually("live again") { workspace.link.isLive }
    try await eventually("sent") { try await workspace.texts().contains("waits") }
    await workspace.close()
  }

  /// The Mac proved itself and is too old, and then something else answers at its address.
  @Test func provenTooOldThenAnImpostor() async throws {
    await daemon.add(thread: plainThread())
    let workspace = try await Device(daemon, id: "dev_1").open()
    func stops() async -> Bool { await daemon.seen.contains { $0.path.hasSuffix("/cancel") } }
    await daemon.turn {
      $0.range = ProtocolRange(min: ProtocolRange.own.max + 1, max: ProtocolRange.own.max + 2)
      $0.cut()
    }
    try await eventually("too old") { workspace.link == .tooOld(.app) }
    await daemon.turn { $0.impostor = true }
    try await eventually("it is another one") { workspace.link == .notVerified }
    try await workspace.cancel(run: "run_1", in: thread)
    // The tap has had its time when the other one has answered some more greetings.
    let greeted = await daemon.greetings
    try await eventually("it goes on trying") { await daemon.greetings > greeted + 3 }
    #expect(await !stops())
    await daemon.turn { $0.impostor = false }
    try await eventually("then it goes to the Mac") { await stops() }
    await workspace.close()
  }

  /// The proof is as old as the greeting. The next one has to bring its own, and without a link there is none.
  @Test func aProofEndsWithItsTry() async throws {
    await daemon.add(thread: plainThread())
    let workspace = try await Device(daemon, id: "dev_1", clock: StoppedClock()).open()
    func stops() async -> Bool { await daemon.seen.contains { $0.path.hasSuffix("/cancel") } }
    await daemon.turn {
      $0.range = ProtocolRange(min: ProtocolRange.own.max + 1, max: ProtocolRange.own.max + 2)
    }
    await workspace.retry()
    try await eventually("too old") { workspace.link == .tooOld(.app) }
    await workspace.pauseSync()
    try await workspace.cancel(run: "run_1", in: thread)
    await workspace.engine.flush()
    #expect(await !stops())
    let before = await daemon.greetings
    await daemon.turn {
      $0.impostor = true
      $0.holds = "/hello"
    }
    await workspace.resumeSync()
    try await eventually("it greets") { await daemon.greetings > before }
    await workspace.engine.flush()
    #expect(await !stops())
    await daemon.letGo()
    try await eventually("it is another one") { workspace.link == .notVerified }
    await workspace.engine.flush()
    #expect(await !stops())
    await workspace.close()
  }

  /// A hole in the log is closed at once, and the screen does not flicker for it. Something else can answer by then.
  @Test func nothingLeavesBeforeTheNextGreeting() async throws {
    await daemon.add(thread: plainThread())
    let workspace = try await Device(daemon, id: "dev_1").open()
    try await eventually("the vault is read") { workspace.secrets.content.isRead }
    // Right after it connected the phone gives the Mac its secret, and that can still be on its way to the Mac itself.
    // What it reads then can be too.
    try await eventually("the secret is there") {
      await daemon.seen.contains { $0.path == "/devices/continuity" }
    }
    let written = {
      await daemon.seen.filter { $0.method != "GET" }.map { "\($0.method) \($0.path)" }
    }
    let (greeted, before) = await (daemon.greetings, written())
    await daemon.turn {
      $0.impostor = true
      $0.holds = "/hello"
      $0.cut(TransportError.closed(4409))
    }
    try await eventually("it greets") { await daemon.greetings > greeted }
    try await workspace.say("for the Mac alone")
    try await workspace.cancel(run: "run_1", in: thread)
    await workspace.engine.flush()
    // A pull at the top of a talk, on a screen that still shows the link.
    #expect(workspace.link.isLive)
    await #expect(throws: TransportError.hostSilent) {
      _ = try await workspace.older(thread, before: 5)
    }
    #expect(await written() == before)
    await daemon.letGo()
    try await eventually("it is another one") { workspace.link == .notVerified }
    #expect(await written() == before)
    await daemon.turn { $0.impostor = false }
    try await eventually("the Mac gets both") {
      let paths = await daemon.seen.map(\.path)
      return paths.contains("/runs/run_1/cancel") && paths.contains { $0.hasSuffix("/messages") }
    }
    await workspace.close()
  }

  /// The range is signed, so nobody on the way can make this side look too old, or the other one.
  @Test func aRangeChangedOnTheWayIsNoRange() async throws {
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    await daemon.turn {
      $0.forgedRange = ProtocolRange(min: 7, max: 9)
      $0.cut()
    }
    try await eventually("the host is not taken for the Mac") { workspace.link == .notVerified }
    await workspace.close()
  }

  /// The Mac was updated between the greeting and the stream.
  @Test func theStreamCanSayItToo() async throws {
    await daemon.add(thread: plainThread())
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    await daemon.turn {
      $0.refusals["/stream"] = ErrorBody(code: .clientTooOld, message: "", retryable: false)
      $0.cut()
    }
    try await eventually("it says which side") { workspace.link == .tooOld(.app) }
    try await workspace.say("waits")
    // The daemon proved itself before it said so, so Stop and Deny still go to it.
    try await workspace.cancel(run: "run_1", in: thread)
    try await workspace.deny("act_1", expiresAt: nil, thread: thread, card: nil)
    try await eventually("stop and no arrive") {
      let paths = await daemon.seen.map(\.path)
      return paths.contains("/runs/run_1/cancel") && paths.contains("/actions/act_1/decision")
    }
    let message = try #require(
      try await workspace.store.outbox().first { $0.mutation.kind == .message })
    #expect(message.state == .queued)
    #expect(await !daemon.seen.contains { $0.path.hasSuffix("/messages") })
    await daemon.turn { $0.refusals["/stream"] = nil }
    try await eventually("sent") { try await workspace.texts().contains("waits") }
    await workspace.close()
  }

  /// The daemon can say it as an error too. Only one that it signed lets anything out; after another one Stop waits for
  /// the next greeting that the daemon signed.
  @Test(arguments: [true, false])
  func theErrorSaysTheSame(isSigned: Bool) async throws {
    // No try follows by itself.
    let workspace = try await Device(daemon, id: "dev_1", clock: StoppedClock()).open()
    await daemon.turn {
      $0.refusalsAreSigned = isSigned
      $0.refusals["/sync"] = ErrorBody(
        code: ErrorCode(rawValue: "client_too_old"), message: "", retryable: false)
    }
    await workspace.retry()
    try await eventually("it says so") { workspace.link == .tooOld(.app, isProven: isSigned) }
    #expect(workspace.link.takesStop == isSigned)
    try await workspace.cancel(run: "run_1", in: thread)
    await workspace.engine.flush()
    if !isSigned {
      #expect(await !daemon.seen.contains { $0.path == "/runs/run_1/cancel" })
      await daemon.turn { $0.impostor = true }
      await workspace.retry()
      try await eventually("nor to another host") { workspace.link == .notVerified }
      #expect(await !daemon.seen.contains { $0.path == "/runs/run_1/cancel" })
      await daemon.turn { $0.impostor = false }
      await workspace.retry()
    }
    try await eventually("stop arrives") {
      await daemon.seen.contains { $0.path == "/runs/run_1/cancel" }
    }
    await workspace.close()
  }

  /// The Mac was updated under an open stream, and only the next message hears of it.
  @Test func aMessageIsNotGivenUpForAnUpdate() async throws {
    await daemon.add(thread: plainThread())
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    await daemon.turn {
      $0.refusals["/threads"] = ErrorBody(code: .clientTooOld, message: "", retryable: false)
      $0.refusals["/stream"] = $0.refusals["/threads"]
    }
    try await workspace.say("waits")
    try await eventually("it says which side") { workspace.link == .tooOld(.app) }
    #expect(try await workspace.store.outbox().map(\.state) == [.queued])
    await daemon.turn { $0.refusals = [:] }
    try await eventually("sent") { try await workspace.texts() == ["waits"] }
    await workspace.close()
  }
}
