import Foundation
import Synchronization
import Testing
import XinuPlatform
import XinuProtocol

@testable import XinuSync

private final class Taking: OwnerMeetings {
  let asked = Mutex<[MeetingAsked]>([])
  let gone = Mutex<[MeetingId]>([])
  /// What is asked while it forgets, and what that said.
  let looks = Mutex<(@Sendable () async -> Int?)?>(nil)
  let seen = Mutex<Int?>(nil)
  func answer(_ asked: MeetingAsked) async -> MeetingSaid {
    self.asked.withLock { $0.append(asked) }
    return MeetingSaid(askId: asked.askId, meetingId: "mtg_1")
  }
  func forget(_ meetings: [MeetingId]) async {
    guard !meetings.isEmpty else { return }
    if let look = looks.withLock({ $0 }) {
      let now = await look()
      seen.withLock { $0 = now }
    }
    gone.withLock { $0 += meetings }
  }
}

/// The notes of a meeting between the Mac app and the daemon.
@MainActor @Suite(.timeLimit(.minutes(5))) struct OwnerMeetingsTests {
  private let mac: DeviceId = "dev_01JZ0000000000000000000001"

  @Test func aBotAsksAndThisMacAnswersOnce() async throws {
    let (daemon, taking) = (FakeDaemon(), Taking())
    let device = try await Device(daemon, id: mac, meetings: taking)
    _ = try await device.open()
    await daemon.say(
      LiveFrame(
        payload: .meetingAsked(MeetingAsked(askId: "ask-1", what: .start, threadId: thread))))
    try await eventually("it answers") { await !daemon.meetings.said.isEmpty }
    #expect(await daemon.meetings.said == [MeetingSaid(askId: "ask-1", meetingId: "mtg_1")])
    #expect(taking.asked.withLock { $0.map(\.threadId) } == [thread])
  }

  @Test func anAppThatTakesNoneSaysSoAtOnce() async throws {
    let daemon = FakeDaemon()
    let device = try await Device(daemon, id: mac)
    _ = try await device.open()
    await daemon.say(LiveFrame(payload: .meetingAsked(MeetingAsked(askId: "ask-2", what: .stop))))
    try await eventually("it answers") { await !daemon.meetings.said.isEmpty }
    #expect(await daemon.meetings.said == [MeetingSaid(askId: "ask-2", reason: .unsupported)])
  }

  @Test func whatTheOwnerDeletesIsForgottenOnThisMacToo() async throws {
    let (daemon, taking) = (FakeDaemon(), Taking())
    let device = try await Device(daemon, id: mac, meetings: taking)
    let store = try await device.open().store
    taking.looks.withLock { $0 = { try? await store.link().lastSeq } }
    let head = await daemon.append(
      .purgeApplied(
        PurgeApplied(n: 1, tombstoneId: "tmb_1", refs: ["mtg_1", "msg_1"], seqs: [])), in: nil)
    try await eventually("it is told") { taking.gone.withLock { !$0.isEmpty } }
    #expect(taking.gone.withLock { $0 } == ["mtg_1"])
    // Should the app end in the middle, the event comes again.
    try await eventually("then it counts") { try await store.link().lastSeq >= head.seq }
    #expect(try #require(taking.seen.withLock { $0 }) < head.seq)
  }

  @Test func aSnapshotForgetsSoundBeforeItMovesTheCursor() async throws {
    let (daemon, taking) = (FakeDaemon(), Taking())
    let device = try await Device(daemon, id: mac, meetings: taking)
    let workspace = try await device.open()
    await workspace.pauseSync()
    let store = workspace.store
    let before = try await store.link().lastSeq
    taking.looks.withLock { $0 = { try? await store.link().lastSeq } }
    await daemon.turn {
      $0.missed.append(
        MissedEntry(
          kind: .purge, id: "tmb_1", refs: ["msg_1", "mtg_1"], proof: Proof(keyId: "k", sig: "s"),
          n: 1))
      $0.append(.systemResumed(PausedOrResumed(by: "dev_2")), in: nil)
      $0.oldest = $0.log.last!.seq + 1
    }
    await workspace.resumeSync()
    try await eventually("the snapshot arrived") { try await store.link().lastSeq > before }
    #expect(taking.gone.withLock { $0 } == ["mtg_1"])
    #expect(taking.seen.withLock { $0 } == before)
    await workspace.close()
  }

  @Test func aMeetingGoesUpAndComesBack() async throws {
    let daemon = FakeDaemon()
    await daemon.turn { daemon in
      daemon.bots = [
        BotRecord(slug: "fern", name: "Fern", state: .active, primary: false, spaces: ["work"]),
        BotRecord(
          slug: "sage", name: "Sage", state: .active, primary: true, spaces: ["work", "personal"]),
      ]
    }
    let device = try await Device(daemon, id: mac)
    let workspace = try await device.open()
    let (op, start) = (UUID(), Date(timeIntervalSince1970: 1_800_000_000))
    try await eventually("the bots are known") { await device.client.bots().count == 2 }
    func begin() async throws -> MeetingRecord {
      try await device.client.beginMeeting(
        as: op, in: nil, title: "Kitchen", sound: .both, at: start)
    }
    let meeting = try await begin()
    #expect(meeting.bot == "sage" && meeting.space == "personal", "the owner's first bot")
    #expect(try await begin().id == meeting.id, "a second try begins no second one")

    let line = MeetingLine(n: 1, at: 0, who: .room, text: "Hello")
    #expect(try await device.client.add([line], to: meeting.id).state == .taking)
    #expect(try await device.client.add([line], to: meeting.id).state == .taking)
    try await device.client.endMeeting(meeting.id, at: start.addingTimeInterval(60))
    #expect(try await device.client.add([], to: meeting.id).state == .ended)

    #expect(try await workspace.meetings().meetings.map(\.id) == [meeting.id])
    #expect(try await workspace.meeting(meeting.id).transcript == [line])
    #expect(await device.client.hasMeeting(meeting.id) == true)
    await daemon.deleteMeeting(meeting.id)
    #expect(await device.client.hasMeeting(meeting.id) == false)
    await #expect { try await device.client.add([line], to: meeting.id) } throws: {
      ($0 as? DaemonError)?.isGone == true
    }
  }
}
