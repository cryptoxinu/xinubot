import Foundation
import Synchronization
import Testing
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuStore

@testable import XinuSync

/// A way that is over once it was closed, as that of the link is. The one of the fake daemon goes on for ever.
private final class ClosedForGood: Transport {
  private let inner: any Transport
  private let state = Mutex<(isClosed: Bool, sockets: [any Socket])>((false, []))
  init(_ inner: any Transport) { self.inner = inner }

  var path: PathState { inner.path }
  var pathChanges: AsyncStream<PathState> { inner.pathChanges }

  private func check() throws {
    if state.withLock({ $0.isClosed }) { throw TransportError.hostSilent }
  }
  func send(_ request: WireRequest) async throws -> WireAnswer {
    try check()
    return try await inner.send(request)
  }
  func open(_ request: WireRequest) async throws -> any Socket {
    try check()
    let socket = try await inner.open(request)
    state.withLock { $0.sockets.append(socket) }
    return socket
  }
  func close() {
    let sockets = state.withLock {
      $0.isClosed = true
      return $0.sockets
    }
    for socket in sockets { socket.close() }
  }
}

/// Rules 26 and 27 of L35: a Mac shows what the phones get as a push, for as long as its app runs.
@MainActor @Suite(.timeLimit(.minutes(5))) struct NoticeLineTests {
  let daemon = FakeDaemon()
  private let place = "xinubot://thread/\(thread)/card/crd_1"

  /// Without the five minutes for a touch, which the clock of these tests would let pass at once.
  private func mac(
    _ clock: any Clock<Duration> = QuickClock(), notices: NoticeWay = .line,
    persistent: Bool = false
  ) async throws -> Device {
    try await Device(
      daemon, id: "dev_1", mirror: MemoryVault(persistent: persistent), clock: clock,
      ways: { [daemon] _, _ in ClosedForGood(daemon.transport) },
      locks: LockRules(idle: nil, onSleep: true, trustsDevice: true), notices: notices)
  }

  private func show(_ id: String, notice: String = "crd_1") -> NoticeShow {
    NoticeShow(
      id: id, notice: notice, level: .timeSensitive,
      body: PushBody(
        kind: "approval", title: "Sage asks for your OK", body: "Send the letter", url: place,
        actionId: "act_1", badge: 2))
  }

  /// Again until the app says that it has it, as the daemon does it when a line ends.
  private func tell(_ show: NoticeShow, on device: Device) async throws -> Notice {
    try await eventually("\(show.id) has come") {
      if await daemon.gotNotices.contains(show.id) { return true }
      await daemon.tell(show)
      return false
    }
    return try #require(
      device.notifier.state.withLock { $0.notes.last { $0.id == show.notice } })
  }

  @Test func aMacShowsWhatTheDaemonTells() async throws {
    let device = try await mac()
    let workspace = try await device.open()
    let plain = try await tell(show("one"), on: device)
    #expect(plain.title == Notice.plainTitle && plain.body == Notice.plainBody)
    #expect(plain.level == .timeSensitive && plain.category == "approval" && plain.rings)
    #expect(plain.url?.absoluteString == place && plain.group == thread)
    #expect(plain.actionId == "act_1")
    #expect(device.notifier.state.withLock { $0.badge } == 2)

    try workspace.show(previews: true)
    let words = try await tell(show("two"), on: device)
    #expect(words.title == "Sage asks for your OK" && words.body == "Send the letter")

    await daemon.tell(NoticeGone(notices: ["crd_1"]))
    await daemon.tell(NoticeBadge(badge: 0))
    try await eventually("it is gone, and so is the number") {
      device.notifier.delivered().isEmpty && device.notifier.state.withLock { $0.badge } == 0
    }
    await device.client.quit()
  }

  @Test func onlyTheCurrentPictureGoesWithAVisiblePreview() async throws {
    let device = try await mac(persistent: true)
    let workspace = try await device.open()
    let cache = try #require(device.identities.noticePictures)
    let first = String(repeating: "a", count: 64)
    let second = String(repeating: "b", count: 64)
    var message = show("one")
    message.body.bot = "sage"
    message.body.picture = first
    try cache.keep(needs: Data([1]), done: Data([2]), bot: "sage", digest: first, for: device.keys)
    #expect(try await tell(message, on: device).picture == nil)
    try workspace.show(previews: true)
    message.id = "two"
    #expect(try await tell(message, on: device).picture == Data([1]))

    try cache.keepOnly(["sage": second], for: device.keys)
    message.id = "old"
    #expect(try await tell(message, on: device).picture == nil)
    message.id = "replacement"
    message.body.picture = second
    try cache.keep(needs: Data([3]), done: Data([4]), bot: "sage", digest: second, for: device.keys)
    #expect(try await tell(message, on: device).picture == Data([3]))
    try workspace.show(previews: false)
    try workspace.show(previews: true)
    message.id = "cleared"
    #expect(try await tell(message, on: device).picture == nil)
    try cache.keep(needs: Data([3]), done: Data([4]), bot: "sage", digest: second, for: device.keys)
    await device.client.take(.locked)
    message.id = "locked"
    #expect(try await tell(message, on: device).picture == nil)
    let paired = try #require(device.identities.load())
    await device.client.wipe()
    #expect(device.identities.load() == nil)
    device.identities.save(paired)
    #expect(device.identities.preview(message.body, for: device.keys).picture == nil)
  }

  enum Change: CaseIterable { case off, unpaired, pairedAgain, newPicture }

  @Test(arguments: Change.allCases)
  func aPreviewCanChangeWhileTheMacChecksAttendance(_ change: Change) async throws {
    let device = try await mac()
    let identities = device.identities
    let keys = device.keys
    var owner = try #require(try identities.identity())
    owner.previews = true
    identities.save(.paired(owner))
    let cache = try #require(identities.noticePictures)
    let digest = String(repeating: "a", count: 64)
    var message = show("one")
    message.body.bot = "sage"
    message.body.picture = digest
    message.body.once = true
    try cache.keep(needs: Data([1]), done: Data([2]), bot: "sage", digest: digest, for: keys)
    #expect(identities.preview(message.body, for: keys).picture == Data([1]))

    let line = NoticeLine(
      daemon: Daemon(
        transport: daemon.transport, signer: try device.vault.signers(keys).device,
        deviceId: owner.deviceId, daemonPub: owner.daemonPub),
      isItsOwn: false, notifier: device.notifier, clock: StoppedClock(),
      preview: { identities.preview($0, for: keys) },
      isAttended: { [owner] in
        switch change {
        case .off:
          var disabled = owner
          disabled.previews = false
          identities.save(.paired(disabled))
        case .unpaired: identities.clear()
        case .pairedAgain: identities.save(.paired(owner.with(keys: KeyRef(with: owner.daemonPub))))
        case .newPicture:
          let next = String(repeating: "b", count: 64)
          do {
            try cache.keepOnly(["sage": next], for: keys)
            try cache.keep(needs: Data([3]), done: Data([4]), bot: "sage", digest: next, for: keys)
          } catch { Issue.record(error) }
        }
        return false
      }, onRevoked: {})
    await line.show(message)
    let shown = try #require(device.notifier.state.withLock { $0.notes.last })
    #expect(shown.picture == nil && shown.comesOverApp)
    if case .newPicture = change {
      #expect(shown.title == message.body.title && shown.body == message.body.body)
    } else {
      #expect(shown.title == Notice.plainTitle && shown.body == Notice.plainBody)
    }
  }

  /// A reminder that this Mac holds was moved on the phone. The Mac says that it has taken the old one away.
  @Test func whatTheMacHoldsAndIsWrongGoesAndItSaysSo() async throws {
    let device = try await mac()
    _ = try await device.open()
    _ = try await tell(show("one"), on: device)
    for (id, version) in [("rem_old", 4), ("rem_new", 5)] {
      device.notifier.schedule(
        Notice(id: id, title: "", body: "", version: version), .at(Date() + 60))
    }
    let held = [HeldGone(before: 5, ids: ["rem_old", "rem_new"])]
    try await eventually("it says so") {
      await daemon.tell(NoticeGone(notices: [], id: "gone-1", held: held))
      return await daemon.gotNotices.contains("gone-1")
    }
    // The app sets one of its own as well, for a Mac that is quiet for long.
    let reminders = device.notifier.pending().filter { $0.hasPrefix("rem_") }
    #expect(reminders == ["rem_new"], "that one is from a newer list")
    await device.client.quit()
  }

  /// The daemon makes up for a reminder that this Mac may not have rung for. Where it stands, it does not ring again.
  @Test func aReminderThatStandsThereDoesNotRingAgain() async throws {
    let device = try await mac()
    _ = try await device.open()
    await device.notifier.show(Notice(id: "rem_1", title: "By itself", body: "", rings: true))
    for id in ["rem_1", "rem_2"] {
      var show = show(id, notice: id)
      show.body.once = true
      _ = try await tell(show, on: device)
    }
    let shown = device.notifier.state.withLock { $0.notes }
    #expect(shown.filter { $0.id == "rem_1" }.map(\.title) == ["By itself"])
    #expect(shown.contains { $0.id == "rem_2" && $0.rings }, "that one was lost here")
    await device.client.quit()
  }

  /// The lock closes the store and the keys of the words, and the notices come all the same.
  @Test func aLockedAppIsToldTooAndASleepingMacIsNot() async throws {
    // How long the app gives an answer to get through is not what is asked here, so that time does not run.
    let device = try await mac(StoppedClock())
    _ = try await device.open()
    _ = try await tell(show("open"), on: device)
    await device.client.take(.locked)
    #expect(device.client.isLocked)
    _ = try await tell(show("locked", notice: "crd_2"), on: device)
    // "Deny" on it goes out while the app stays locked, and the line is there again after it.
    let isSent = try await device.client.carry(
      Mutation(kind: .denial, route: "POST /actions/act_1/decision"))
    #expect(isSent && device.client.isLocked)
    _ = try await tell(show("denied", notice: "crd_2"), on: device)
    // So it is when the app reads something again behind its lock: the host knows this Mac by one way at a time.
    var isAlone = false
    await device.client.wake(within: .seconds(60)) { [daemon] _ in
      isAlone =
        (try? await eventually("the line made way") { await daemon.listening == 0 }) != nil
    }
    #expect(isAlone && device.client.isLocked)
    _ = try await tell(show("woken", notice: "crd_2"), on: device)

    await device.client.take(.sleep)
    try await eventually("no line") { await daemon.listening == 0 }
    await device.client.take(.wake)
    try await eventually("one line") { await daemon.listening == 1 }
    _ = try await tell(show("awake", notice: "crd_3"), on: device)

    // With the app go its notices, and it does not begin again.
    await device.client.quit()
    try await eventually("the line has ended") { await daemon.listening == 0 }
    #expect(device.notifier.delivered().isEmpty)
    #expect(device.notifier.state.withLock { $0.badge } == 0)
    await device.client.take(.locked)
    #expect(await daemon.listening == 0)
  }

  /// Over the app itself a notice comes only when nobody sits before it: then nobody sees there what it says.
  @Test func aNoticeComesOverAnAppThatNobodyLooksAt() async throws {
    let device = try await mac(StoppedClock())
    await device.client.start()
    let workspace = try opened(device.client)
    try await eventually("one line") { await daemon.listening == 1 }
    await workspace.touched()
    #expect(try await !tell(show("there"), on: device).comesOverApp)
    await device.client.take(.hidden)
    #expect(try await tell(show("hidden"), on: device).comesOverApp)
    await device.client.take(.seen)
    await device.client.take(.behind)
    #expect(try await tell(show("behind"), on: device).comesOverApp)
    await workspace.touched()
    await device.client.take(.locked)
    #expect(try await tell(show("locked"), on: device).comesOverApp)
    await device.client.quit()
  }

  /// A line that ends is opened again. A word on it that nobody knows ends nothing.
  @Test func aLineThatEndsBeginsAgain() async throws {
    let device = try await mac()
    _ = try await device.open()
    try await eventually("one line") { await daemon.listening == 1 }
    await daemon.tell(["type": "something new"])
    _ = try await tell(show("one"), on: device)
    await daemon.cut()
    _ = try await tell(show("two"), on: device)
    await device.client.quit()
  }

  /// A Mac whose app is locked hears at once that it was revoked, and keeps nothing until somebody opens it.
  @Test func aLockedMacThatIsRevokedKeepsNothing() async throws {
    let device = try await mac()
    _ = try await device.open()
    await device.client.take(.locked)
    _ = try await tell(show("one"), on: device)
    await daemon.revoke(signed: false)
    let before = await daemon.greetings
    try await eventually("it tried again") { await daemon.greetings > before + 2 }
    #expect(device.client.isLocked, "a word that nobody signed ends nothing")
    await daemon.revoke()
    try await eventually("unpaired") {
      if case .unpaired = device.client.phase { true } else { false }
    }
    #expect(device.client.wasRevoked && device.notifier.delivered().isEmpty)
    #expect(try device.identities.identity() == nil)
  }

  /// Apple tells an iPhone, and the daemon would take no line from one.
  @Test func aPhoneOpensNoLine() async throws {
    let device = try await mac(notices: .push)
    _ = try await device.open()
    await device.client.take(.locked)
    #expect(await daemon.listening == 0)
  }
}
