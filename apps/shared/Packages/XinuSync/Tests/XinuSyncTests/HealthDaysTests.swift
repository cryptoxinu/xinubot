import Foundation
import Testing
import XinuPlatform
import XinuProtocol
import XinuSigning
import XinuStore

@testable import XinuSync

/// The host gets the report at once. A phone that cancels the request loses its answer.
private struct HeldHealthReply: Transport {
  let inner: any Transport
  let wait: AsyncStream<Void>
  var path: PathState { inner.path }
  var pathChanges: AsyncStream<PathState> { inner.pathChanges }

  func send(_ request: WireRequest) async throws -> WireAnswer {
    let answer = try await inner.send(request)
    if request.method == "POST", request.path.hasSuffix("/health-days") {
      for await _ in wait {}
      try Task.checkCancellation()
    }
    return answer
  }

  func open(_ request: WireRequest) async throws -> any Socket { try await inner.open(request) }
}

/// The numbers of Apple Health on the phone. All days here are made up.
@MainActor @Suite("health.phone", .closesFirst) struct HealthDaysTests {
  let daemon = FakeDaemon()
  private static let made = 48_213
  private let days = CalendarDay.last(HealthDays.sentDays, until: Date(), in: .current).map(\.name)
  private var today: OwnDay { days.last ?? "" }
  private var yesterday: OwnDay { days[days.count - 2] }

  private func health(asked: Set<DayNumber> = Set(DayNumber.allCases)) -> TestHealth {
    TestHealth(
      [.steps: [today: Self.made, yesterday: 9_000], .sleep: [today: 431]], asked: asked)
  }

  private func device(
    _ health: TestHealth?, mirror: any MirrorVault = MemoryVault()
  ) async throws -> Device {
    try await Device(daemon, id: "dev_1", mirror: mirror, health: health)
  }

  private func on(_ kinds: [HealthKind] = [.steps], revision: Int = 1) async {
    await daemon.quietly(
      health: FakeHealthDays(HealthState(revision: revision, kinds: kinds, holds: false)))
  }

  /// Every request for the numbers was answered and nothing more is on its way.
  private func settled(_ workspace: Workspace) async { await workspace.healthDays.sendNow() }

  private var reports: [HealthDaysReport] {
    get async { await daemon.health?.reports ?? [] }
  }

  private func files(in folder: URL) -> [URL] {
    FileManager.default.enumerator(at: folder, includingPropertiesForKeys: nil)?
      .compactMap { $0 as? URL }.filter { !$0.hasDirectoryPath } ?? []
  }

  // MARK: health.off

  @Test("health.off: before the switch and after it nothing is read")
  func readsNothingWhileOff() async throws {
    await daemon.quietly(health: FakeHealthDays())
    let health = health()
    let workspace = try await device(health).open()
    await settled(workspace)
    #expect(health.now.withLock { $0.reads } == 0)
    #expect(await reports.isEmpty)
    let body = workspace.healthDays.body(of: [.steps], older: false)
    #expect(body.revision == 1 && body.from == nil)
    try await workspace.submit(.healthKinds(body), reason: "Read them")
    try await eventually("sent") { await reports.count == 1 }
    let report = try #require(await reports.first)
    #expect(report.revision == 1 && report.zone == TimeZone.current.identifier)
    // What was not signed is not read either.
    #expect(Set(report.days.map(\.kind)) == [.steps])
    #expect(report.days.first { $0.day == today }?.value == Self.made)
    try await workspace.healthDays.switchOff()
    #expect(!workspace.healthDays.isOn)
    let reads = health.now.withLock { $0.reads }
    try await eventually("heard") { await daemon.health?.isOn == false }
    await settled(workspace)
    #expect(health.now.withLock { $0.reads } == reads)
    #expect(await daemon.health?.values[.steps]?[today] == Self.made)
  }

  @Test("health.off: it holds here without a connection, and the host hears it later")
  func offWithoutAConnection() async throws {
    await on()
    let health = health()
    let workspace = try await device(health).open()
    try await eventually("sent") { await reports.count == 1 }
    await workspace.healthDays.show()
    #expect(workspace.healthDays.shown?.days.isEmpty == false)
    await daemon.turn {
      $0.unreachable = .hostSilent
      $0.cut()
    }
    try await eventually("gone") { !workspace.link.isLive }
    try await workspace.healthDays.switchOff()
    #expect(!workspace.healthDays.isOn && workspace.healthDays.shown == nil)
    let reads = health.now.withLock { $0.reads }
    health.now.withLock { $0.values[.steps]?[today] = 1 }
    await daemon.turn { $0.unreachable = nil }
    try await eventually("heard") { await daemon.health?.isOn == false }
    try await eventually("said") { workspace.healthDays.state?.kinds.isEmpty == true }
    #expect(health.now.withLock { $0.reads } == reads)
    #expect(await reports.count == 1)
  }

  @Test("health.off: switched off on another device, an open page loses the numbers")
  func offElsewhere() async throws {
    await on()
    let workspace = try await device(health()).open()
    try await eventually("sent") { await reports.count == 1 }
    await workspace.healthDays.show()
    try await eventually("shown") { workspace.healthDays.shown?.days.isEmpty == false }
    await daemon.turn { $0.turnHealthOff() }
    try await eventually("gone") {
      !workspace.healthDays.isOn && workspace.healthDays.shown == nil
    }
  }

  // MARK: The days

  @Test("health.days: the same days again are sent once, and a corrected day goes again")
  func sendsWhatIsNew() async throws {
    await on()
    let health = health()
    let workspace = try await device(health).open()
    try await eventually("sent") { await reports.count == 1 }
    await settled(workspace)
    #expect(await reports.count == 1)
    health.now.withLock { $0.values[.steps]?[yesterday] = 9_500 }
    await settled(workspace)
    #expect(await reports.count == 2)
    #expect(await daemon.health?.values[.steps]?[yesterday] == 9_500)
    #expect(await reports.last?.days.count == HealthDays.sentDays)
  }

  @Test("health.no_value: nothing from Health is no zero and takes nothing away")
  func saysNothingOfNothing() async throws {
    await on([.steps, .pulse])
    let health = health()
    let workspace = try await device(health).open()
    try await eventually("sent") { await reports.count == 1 }
    // Of the pulse nobody knows whether there is none or whether reading was not allowed.
    let sent = await reports.flatMap(\.days)
    #expect(Set(sent.map(\.kind)) == [.steps])
    #expect(sent.allSatisfy { $0.value != 0 })
    // The same for all of them, as after the owner has forbidden it in the settings of iOS.
    health.now.withLock { $0.values = [:] }
    await settled(workspace)
    #expect(await reports.count == 1)
    // A phone that is locked says nothing either.
    health.now.withLock {
      $0.values = [.steps: [today: 5]]
      $0.isLocked = true
    }
    await settled(workspace)
    #expect(await reports.count == 1)
    #expect(await daemon.health?.values[.steps]?[today] == Self.made)
  }

  @Test("health.no_value: a day that the owner did not open is not called empty")
  func aDayBeforeTheWindow() async throws {
    await on()
    let health = health()
    health.now.withLock { $0.opensFrom = today }
    // The first answer can arrive after open returns. Keep the app open for its automatic send.
    await daemon.turn { $0.holdsAnswer = "/health-days" }
    let workspace = try await device(health).open()
    try await eventually("asked for the switch") { await daemon.waiting == 1 }
    await daemon.letGo()
    try await eventually("sent") { await reports.count == 1 }
    try await eventually("the host has them") { workspace.healthDays.state?.holds == true }
    #expect(await reports.first?.days.map(\.day) == [today])
  }

  /// The stream can tell of an upload before the answer to that very request arrives.
  @Test(arguments: [false, true])
  func hearingOfASendingDoesNotStartAnother(pageOpen: Bool) async throws {
    await on()
    let health = health(asked: [])
    let workspace = try await device(health).open()
    let days = workspace.healthDays
    try await eventually("switched on") { days.isOn }
    if pageOpen { await days.show() }
    await days.waitForSending()
    await daemon.turn { $0.holdsAnswer = "/health-days" }
    try await days.askSystem()
    try await eventually("heard before the answer") {
      let waiting = await daemon.waiting
      return waiting > 0 && days.state?.holds == true
    }
    await daemon.letGo()
    if pageOpen {
      try await eventually("the page read the days again") { days.shown?.state.holds == true }
    }
    await days.waitForSending()
    #expect(health.now.withLock { $0.reads } == 1)
    #expect(await reports.count == 1)
  }

  @Test(arguments: [false, true])
  func openingThePageDuringTheFirstUpload(corrected: Bool) async throws {
    await on()
    let health = health()
    let (wait, release) = AsyncStream<Void>.makeStream()
    defer { release.finish() }
    let way = HeldHealthReply(inner: daemon.transport, wait: wait)
    let workspace = try await Device(daemon, id: "dev_1", way: way, health: health).open()
    let days = workspace.healthDays
    try await eventually("the host took the first report") { days.state?.holds == true }
    #expect(await reports.count == 1)

    if corrected { health.now.withLock { $0.values[.steps]?[yesterday] = 9_500 } }
    await days.show()
    #expect(days.shown?.state.holds == true)
    release.finish()
    await days.waitForSending()
    #expect(health.now.withLock { $0.reads } == 2)
    #expect(await reports.count == (corrected ? 2 : 1))
    #expect(await daemon.health?.values[.steps]?[yesterday] == (corrected ? 9_500 : 9_000))
  }

  @Test("a refused report is tried again on the next read")
  func retriesAfterRefusal() async throws {
    await on()
    let workspace = try await device(health(asked: [])).open()
    let days = workspace.healthDays
    try await eventually("switched on") { days.isOn }
    await days.waitForSending()
    await daemon.turn {
      $0.refusals["/health-days"] = ErrorBody(code: .invalidArgument, message: "", retryable: false)
    }
    try await days.askSystem()
    await days.waitForSending()
    #expect(await daemon.seen.contains { $0.method == "POST" && $0.path == "/health-days" })
    #expect(await reports.isEmpty)
    await daemon.turn { $0.refusals["/health-days"] = nil }
    await days.sendNow()
    #expect(await reports.count == 1)
  }

  @Test("the sheet of the system comes once, and nothing is read before it")
  func asksTheSystemFirst() async throws {
    await on()
    let health = health(asked: [])
    let workspace = try await device(health).open()
    await settled(workspace)
    #expect(health.now.withLock { $0.reads } == 0)
    try await workspace.healthDays.askSystem()
    #expect(health.now.withLock { $0.asked } == [.steps])
    try await eventually("sent") { await reports.count == 1 }
  }

  @Test("a device without Apple Health shows the numbers and sends none")
  func aMac() async throws {
    await on()
    let workspace = try await device(nil).open()
    await settled(workspace)
    #expect(!workspace.healthDays.canRead && workspace.healthDays.isOn)
    #expect(await reports.isEmpty)
  }

  // MARK: health.no_reimport

  @Test(
    "health.no_reimport: after a deletion only later days go, until the owner asks for older ones")
  func onlyLaterDaysAfterADeletion() async throws {
    await on()
    let workspace = try await device(health()).open()
    try await eventually("sent") { await reports.count == 1 }
    await daemon.turn { [today] in $0.purgeHealth(before: today) }
    try await eventually("today alone") { await reports.count == 2 }
    #expect(await reports.last?.days.map(\.day) == [today])
    #expect(await reports.last?.revision == 2)
    #expect(await daemon.health?.values[.steps]?[yesterday] == nil)
    // The owner asks, and signs the first day.
    #expect(workspace.healthDays.olderDay == days.first)
    let body = workspace.healthDays.body(of: [.steps], older: true)
    #expect(body.revision == 3 && body.from == days.first)
    try await workspace.submit(.healthKinds(body), reason: "Read them")
    try await eventually("all again") {
      await daemon.health?.values[.steps]?[yesterday] == 9_000
    }
    #expect(workspace.healthDays.olderDay == nil)
  }

  @Test(
    "health.late_upload: days from before a deletion that the phone had not heard of are refused")
  func aLateSending() async throws {
    await on()
    let health = health()
    let workspace = try await device(health).open()
    try await eventually("sent") { await reports.count == 1 }
    try await eventually("heard of the first sending") { workspace.healthDays.state?.holds == true }
    await workspace.healthDays.waitForSending()
    // The host has deleted all of it, and the word of that has not come here.
    await daemon.turn { [today] in
      var health = $0.health
      _ = health?.purge(before: today)
      $0.quietly(health: health)
    }
    health.now.withLock { $0.values[.steps]?[yesterday] = 9_001 }
    // It still believes in the earlier revision.
    #expect(workspace.healthDays.state?.revision == 1)
    try await workspace.healthDays.askSystem()
    try await eventually("refused, then asked how it stands") {
      workspace.healthDays.state?.revision == 2
    }
    let late = await daemon.health?.late
    #expect(late == 1)
    try await eventually("today alone") { await reports.count == 2 }
    #expect(await reports.last?.revision == 2)
    #expect(await reports.last?.days.map(\.day) == [today])
    #expect(await daemon.health?.values[.steps]?[yesterday] == nil)
  }

  // MARK: health.phone_backup

  @Test("health.phone_backup: the days are in no file, and the mirror of the talks is in no backup")
  func leavesNothingOnTheDisk() async throws {
    let folder = Opened.folder()
    await on()
    let device = try await device(health(), mirror: FolderVault(folder: folder))
    let workspace = try await device.open()
    try await eventually("sent") { await reports.count == 1 }
    await workspace.healthDays.show()
    #expect(workspace.healthDays.shown?.days.contains { $0.value == Self.made } == true)
    // Off lies on the disk while it waits, and has no number in it.
    try await workspace.healthDays.switchOff()
    try await eventually("heard") { await daemon.health?.isOn == false }
    let store = folder.appending(path: device.keys.pairing)
    let isLeftOut = try store.resourceValues(forKeys: [.isExcludedFromBackupKey])
    #expect(isLeftOut.isExcludedFromBackup == true)
    let files = files(in: folder)
    #expect(!files.isEmpty)
    for file in files {
      let bytes = try Data(contentsOf: file)
      #expect(bytes.range(of: Data("\(Self.made)".utf8)) == nil, "\(file.lastPathComponent)")
    }
  }
}
