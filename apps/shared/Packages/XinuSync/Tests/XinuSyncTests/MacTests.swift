import Foundation
import Testing
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuStore

@testable import XinuSync

/// What this device keeps of the Mac beside the talks: its log, the other devices, and what may not leave it.
@MainActor @Suite struct MacTests {
  let daemon = FakeDaemon()

  // MARK: AuditHead

  /// The app is opened, sees the log, and is opened again after `change`.
  private func note(
    restored: Bool = false, _ change: @escaping @Sendable (inout FakeSettings) -> Void
  ) async throws -> (AuditNote?, Device) {
    let device = try await Device(daemon, id: "dev_1")
    let first = try await device.open()
    try await eventually("seen") { try device.identities.identity()?.auditN == 3 }
    await first.close()
    await daemon.set(change)
    if restored { await daemon.restore(for: "dev_1") }
    let again = device.relaunched()
    let workspace = try await again.open()
    let length = await daemon.settings.audit.count
    try await eventually("compared") {
      let known = try again.identities.identity()
      return known?.auditN == length || workspace.auditNote != nil
    }
    return (workspace.auditNote, again)
  }

  @Test func aLogThatGoesOnIsFine() async throws {
    let (note, _) = try await note { $0.note("more") }
    #expect(note == nil)
  }

  @Test func aShorterLogIsTold() async throws {
    let (note, device) = try await note { $0.audit.removeLast() }
    #expect(note == .changed)
    // It is there at the next opening too, although nothing changed since.
    let later = try await device.relaunched().open()
    #expect(later.auditNote == .changed)
  }

  @Test func anotherEntryUnderTheSameNumberIsTold() async throws {
    let (note, device) = try await note {
      $0.audit.removeLast()
      $0.note("something else")
      $0.note("more")
    }
    #expect(note == .changed)
    guard case .open(let workspace) = device.client.phase else { return #expect(Bool(false)) }
    // A closed Face ID leaves it there, and the face takes it away.
    device.session.set(opens: false)
    await workspace.dismissAuditNote()
    #expect(workspace.auditNote == .changed)
    device.session.set(opens: true)
    await workspace.dismissAuditNote()
    #expect(workspace.auditNote == nil)
    #expect(try device.identities.identity()?.auditN == 4)
  }

  @Test func aRestoreIsNoAlarmAndSaysWhatIsGone() async throws {
    let (note, _) = try await note(restored: true) {
      $0.audit.removeLast(2)
      $0.note("restore")
    }
    #expect(note == .restored(lost: 2))
  }

  @Test func aNewEpochWithoutARestoreInTheLogIsAnAlarm() async throws {
    let (note, _) = try await note(restored: true) { $0.audit.removeLast() }
    #expect(note == .changed)
  }

  // MARK: Other devices

  @Test func aNewDeviceIsAskedAboutOnce() async throws {
    await daemon.enrol(other: "dev_2", name: "Tablet")
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    try await eventually("the first look") {
      try device.identities.identity()?.knownDevices == ["dev_2"]
    }
    #expect(workspace.newDevices.isEmpty)

    await daemon.enrol(other: "dev_3", name: "Another phone")
    try await eventually("asked") { workspace.newDevices.map(\.id) == ["dev_3"] }
    let came = try #require(workspace.arrival(of: "dev_3"))
    #expect(abs(came.timeIntervalSinceNow) < 60)
    #expect(workspace.arrival(of: "dev_2") == nil)
    await workspace.close()
    let again = try await device.relaunched().open()
    try await eventually("asked again") { again.newDevices.map(\.id) == ["dev_3"] }
    #expect(again.arrival(of: "dev_3") == came)
    try again.know("dev_3")
    #expect(again.newDevices.isEmpty)
    #expect(try device.identities.identity()?.arrivals == [:])
    await again.checkDevices()
    #expect(again.newDevices.isEmpty)
  }

  /// Where a card asks about the new device, no second question stands beside it, and its answer settles both.
  @Test func aNewDeviceIsAskedAboutInOnePlace() async throws {
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    try await eventually("the first look") {
      try device.identities.identity()?.knownDevices != nil
    }
    await daemon.enrol(other: "dev_3", name: "Another phone")
    try await eventually("asked") { workspace.newDevices.count == 1 }
    await daemon.add(
      card: CardRecord(
        id: "crd_1", threadId: thread, state: .open, createdBy: .engine,
        body: .notice(
          NoticeCard(
            code: "device_enrolled", text: "Another phone was added.", actions: [.ack, .notMe],
            device: NoticeDevice(id: "dev_3", shownTo: ["dev_1"])))))
    try await eventually("only the card asks") { workspace.newDevices.isEmpty }
    #expect(try device.identities.identity()?.knownDevices == [])
    try await workspace.now(
      Mutation(
        kind: .other, route: "POST /cards/crd_1/answer",
        body: ["answer": .object(["action": .string("ack")])]))
    try await eventually("known") {
      try device.identities.identity()?.knownDevices == ["dev_3"]
    }
    #expect(workspace.newDevices.isEmpty)
  }

  /// The daemon says of which new device this one cannot say that it is the owner's.
  @Test func whatWouldBeRefusedIsKnownBeforehand() async throws {
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    let card = { (about: DeviceId) in
      CardRecord(
        id: "crd_\(about)", threadId: thread, state: .open, createdBy: .engine,
        body: .notice(
          NoticeCard(
            code: "device_enrolled", text: "A device was added.", actions: [.ack, .notMe],
            device: NoticeDevice(id: about, shownTo: ["dev_1"]))))
    }
    await daemon.set {
      $0.notByYou = [NotByYou(deviceId: "dev_3", why: "Say on another one that this was you")]
    }
    await daemon.enrol(other: "dev_3", name: "Another phone")
    try await eventually("heard") {
      workspace.whyNoOK(card("dev_3")) == "Say on another one that this was you"
    }
    #expect(workspace.whyNoOK(card("dev_4")) == nil && workspace.canApprove)
    await daemon.set { $0.notByYou = [] }
    await workspace.checkDevices()
    #expect(workspace.whyNoOK(card("dev_3")) == nil)
    await workspace.close()
  }

  @Test func thisWasNotMeEndsTheOther() async throws {
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    try await eventually("the first look") {
      try device.identities.identity()?.knownDevices != nil
    }
    await daemon.enrol(other: "dev_3", name: "Another phone")
    try await eventually("asked") { workspace.newDevices.count == 1 }
    await daemon.set {
      $0.work["dev_3"] = [DeviceWork(bot: "primary", threadId: "thr_1", title: "A letter")]
    }
    try await workspace.remove(device: "dev_3", stopping: true)
    #expect(workspace.newDevices.isEmpty)
    #expect(await daemon.devices["dev_3"] == nil)
    #expect(await daemon.settings.work["dev_3"] == nil, "one request ends both")
    #expect(workspace.link.isLive)
  }

  // MARK: What stays here

  /// There is a password in the draft, so the Mac did not keep it. The words of the owner stay, and those of another
  /// device are offered beside them.
  @Test func aDraftThatTheMacDidNotKeepIsNotLost() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    await daemon.add(thread: plainThread())
    await daemon.set { $0.keepsDraftsApart = true }
    let device = try await Device(daemon, id: "dev_1", mirror: FolderVault(folder: folder))
    let workspace = try await device.open()
    await workspace.ownerState.type(unsent("the password is on the note"), in: thread)
    try await eventually("asked") {
      await daemon.seen.contains { $0.method == "PUT" && $0.path.contains("unsent") }
    }
    try await Task.sleep(for: .milliseconds(50))
    #expect(try await workspace.store.composer(thread).dirty)

    await daemon.store(
      "unsent:\(thread)",
      .object([
        "text": .string("from the Mac"), "ranges": .array([]),
        "attachments": .array([]),
      ]), "dev_2")
    try await eventually("offered") {
      try await workspace.store.composer(thread).other?.text == "from the Mac"
    }
    #expect(
      try await workspace.store.composer(thread).text.text == "the password is on the note")
    // The app ends and comes back: they are still there.
    await workspace.close()
    let again = try await device.relaunched().open()
    #expect(try await again.store.composer(thread).text.text == "the password is on the note")
  }

  /// A file goes up with its message and not before. Until then this device alone has it, also when it starts anew.
  @Test func aFileOfYesterdaysDraftStillArrives() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    await daemon.add(thread: plainThread())
    let device = try await Device(daemon, id: "dev_1", mirror: FolderVault(folder: folder))
    let workspace = try await device.open()
    let bytes = Data("a ticket".utf8)
    let file = try await workspace.attach(bytes, name: "ticket.txt", mediaType: "text/plain")
    let words = UnsentText(text: "for tomorrow", ranges: [], attachments: [file])
    await workspace.ownerState.type(words, in: thread)
    try await eventually("the words are there") {
      await daemon.state["unsent:\(thread)"] != nil
    }
    #expect(await daemon.blob(file.blob) == nil)
    await workspace.close()

    let again = try await device.relaunched().open()
    #expect(try await again.store.composer(thread).text == words)
    try await again.send(
      [.text(TextBlock(text: "for tomorrow", inputKind: .typed)), .attachment(file)], in: thread,
      typed: words)
    try await eventually("it arrives") { await daemon.messages.count == 1 }
    #expect(await daemon.blob(file.blob) == bytes)
  }

  // MARK: Stop and Pause

  /// The Stop waited for a connection. Meanwhile the owner asked more on another device, and that goes on.
  @Test func aStopEndsOnlyWhatThisDeviceKnewOf() async throws {
    await daemon.add(thread: plainThread())
    await daemon.run("run_1", .running, in: thread)
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    try await eventually("it runs") {
      try await workspace.store.thread(thread, limit: 9).run != nil
    }
    await workspace.pauseSync()
    try await workspace.cancel(run: "run_1", in: thread)
    let more = MessageRecord(
      id: "msg_2", threadId: thread, role: .owner, source: .owner,
      blocks: [.text(TextBlock(text: "and the train?", inputKind: .typed))], deviceId: "dev_2",
      clientOpId: "op_2", runId: "run_1", origin: .owner, createdAt: 5)
    await daemon.add(message: more)
    await workspace.resumeSync()
    try await eventually("left alone") {
      try await workspace.store.outbox().contains {
        $0.mutation.kind == .cancel && $0.state == .refused
          && $0.lastError?.rawValue == CancelAnswer.Reason.newerMessage.rawValue
      }
    }
    // The next tap knows of it, once it is read here: Stop goes before that.
    try await eventually("it is read") { try await workspace.texts().contains("and the train?") }
    try await workspace.cancel(run: "run_1", in: thread)
    try await eventually("it ends") {
      try await workspace.store.thread(thread, limit: 9).run?.state != .running
    }
  }

  /// "Paused" is the word of the daemon, and a tap without a connection does nothing, now or later.
  @Test func pauseIsNeverQueued() async throws {
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    await daemon.turn { $0.unreachable = .noInternet }
    await daemon.cut()
    try await eventually("gone") { !workspace.link.isLive }
    await #expect(throws: (any Error).self) { try await workspace.pause() }
    #expect(try await workspace.store.outbox().isEmpty)
    await daemon.turn { $0.unreachable = nil }
    await workspace.retry()
    try await eventually("back") { workspace.link == .live }
    #expect(await daemon.settings.isPaused == false)

    try await workspace.pause()
    try await eventually("paused") { workspace.link == .paused }
    try await workspace.submit(
      .resume(OwnerResume(expiresAt: 0, epoch: 0, deviceId: "", nonce: "")), reason: "go on")
    try await eventually("goes on") { workspace.link == .live }
  }

  /// While the Mac is made ready for a restart, what the owner writes waits here, and goes out once when that is over.
  @Test func aMessageWaitsForTheRestartOfTheMac() async throws {
    await daemon.add(thread: plainThread())
    let workspace = try await Device(daemon, id: "dev_1").open()
    let back = Date().millis + 10 * 60_000
    await daemon.append(
      .systemPaused(PausedOrResumed(by: "restart", nextExpectedAt: back)), in: nil)
    try await eventually("it is known") { workspace.news.macBackAt == back }
    try await workspace.say("Are you there?")
    // The owner pauses it as well, and the restart is still on its way.
    await daemon.append(
      .systemPaused(PausedOrResumed(by: "dev_2", nextExpectedAt: back)), in: nil)
    try await Task.sleep(for: .milliseconds(300))
    #expect(workspace.news.macBackAt == back)
    #expect(try await workspace.store.outbox().map(\.state) == [.queued])
    // Only the hold of the restart is over. Whatever else holds the Mac has no time.
    await daemon.append(.systemPaused(PausedOrResumed(by: "dev_2")), in: nil)
    try await eventually("it goes out") { try await workspace.store.outbox().isEmpty }
    #expect(workspace.news.macBackAt == nil)
    await workspace.close()
  }

  @Test func theEmptyBatteryIsKnownUntilTheMacIsFedAgain() async throws {
    let workspace = try await Device(daemon, id: "dev_1").open()
    await daemon.append(.hostLowPower(HostLowPower(percent: 9)), in: nil)
    try await eventually("it is known") { workspace.news.emptied?.percent == 9 }
    await daemon.append(
      .healthChanged(HealthChanged(component: "host.battery", state: "ok")), in: nil)
    try await eventually("it is over") { workspace.news.emptied == nil }
    await workspace.close()
  }

  /// A secret goes to the Mac and is in no store and no error here.
  @Test func aSecretIsKeptNowhereHere() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let device = try await Device(daemon, id: "dev_1", mirror: FolderVault(folder: folder))
    let workspace = try await device.open()
    let secret = "not-a-real-key-\(UUID().uuidString)"
    try await workspace.keep(secret: secret, as: .signIn("provider.anthropic"))
    #expect(await daemon.settings.secrets == ["provider.anthropic": secret])
    #expect(try await workspace.store.outbox().isEmpty)
    await daemon.turn { $0.unreachable = .noInternet }
    await daemon.cut()
    try await eventually("gone") { !workspace.link.isLive }
    do {
      try await workspace.keep(secret: secret, as: .signIn("provider.anthropic"))
      Issue.record("it needs a connection")
    } catch { #expect(!"\(error)".contains(secret)) }
    await workspace.close()
    let files = FileManager.default.enumerator(at: folder, includingPropertiesForKeys: nil)
    for case let file as URL in files?.allObjects ?? [] {
      guard let data = try? Data(contentsOf: file) else { continue }
      #expect(data.range(of: Data(secret.utf8)) == nil, "\(file.lastPathComponent)")
    }
  }

  // MARK: Notices

  /// QuietHost: at the earlier of 26 hours after the last contact and ten minutes after the Mac said it would be back.
  @Test func theQuietNoticeComesAtTheEarlierTime() {
    let contact = Date(timeIntervalSince1970: 1_000_000)
    let hour: TimeInterval = 3600
    #expect(OwnNotices.quiet(after: contact, nextExpected: nil) == contact + 26 * hour)
    #expect(
      OwnNotices.quiet(after: contact, nextExpected: contact + 7 * hour)
        == contact + 7 * hour + 10 * 60)
    #expect(
      OwnNotices.quiet(after: contact, nextExpected: contact + 40 * hour) == contact + 26 * hour)
    #expect(OwnNotices.quiet(after: contact, nextExpected: contact - hour) == contact + 26 * hour)
  }

  /// It is there without a push and without a network, and it says nothing of the Mac until the owner wants words.
  @Test func theQuietNoticeWaitsOnThisDevice() async throws {
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    try await eventually("set") { device.notifier.pending().contains(OwnNotices.quietId) }
    let notice = device.notifier.state.withLock { $0.scheduled.first?.notice }
    #expect(notice?.body == Notice.plainBody)
    try workspace.show(previews: true)
    await workspace.close()
    let again = device.relaunched()
    let reopened = try await again.open()
    try await eventually("with words") {
      again.notifier.state.withLock { $0.scheduled.first?.notice.body.contains("quiet since") }
        == true
    }
    let own = OwnNotices(notifier: again.notifier, showsWords: { true })
    let now = Date()
    await own.build(ends: now.addingTimeInterval(30 * 86400), now: now)
    let pending = again.notifier.state.withLock { $0.scheduled }
    #expect(Set(pending.map { $0.notice.id }) == [OwnNotices.quietId, OwnNotices.buildId])
    #expect(pending.allSatisfy { $0.notice.body != Notice.plainBody })
    try reopened.show(previews: false)
    try await eventually("both notices keep their time and destination without words") {
      again.notifier.state.withLock { state in
        pending.allSatisfy { old in
          state.scheduled.contains {
            $0.notice.id == old.notice.id && $0.time == old.time && $0.notice.url == old.notice.url
              && $0.notice.body == Notice.plainBody && $0.notice.title == Notice.plainTitle
          }
        }
      }
    }
  }

  /// BuildExpiry: once for each build, 14 days ahead.
  @Test func theEndOfTheBuildIsToldOnce() async throws {
    let notifier = TestNotifier()
    let own = OwnNotices(notifier: notifier, showsWords: { true })
    let now = Date(timeIntervalSince1970: 1_000_000)
    let day: TimeInterval = 24 * 3600
    await own.build(ends: nil, now: now)
    #expect(notifier.pending().isEmpty)
    await own.build(ends: now + 90 * day, now: now)
    guard case .at(let time)? = notifier.state.withLock({ $0.scheduled.first?.time }) else {
      Issue.record("nothing is set")
      return
    }
    #expect(time == now + 76 * day)
    // It was shown, and the app is opened again: it does not come twice.
    notifier.show(Notice(id: OwnNotices.buildId, title: "", body: ""))
    await own.build(ends: now + 90 * day, now: now + 77 * day)
    #expect(notifier.pending().isEmpty)
  }
}
