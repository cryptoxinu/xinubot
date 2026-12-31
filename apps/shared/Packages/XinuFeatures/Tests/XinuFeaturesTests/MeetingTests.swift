import Foundation
import SwiftUI
import Testing
import XinuCards
import XinuDemo
import XinuPlatform
import XinuProtocol
import XinuSpeech
import XinuSpeechTesting
import XinuSync

@testable import XinuFeatures

private struct Shut: Error {}

private struct Plain: SoundSeal {
  func seal(_ data: Data) -> Data { data }
  func open(_ data: Data) -> Data { data }
}

/// A Mac of the invented daemon that hears a meeting as the test says it.
@MainActor
private final class Bureau {
  let demo: Demo
  let workspace: Workspace
  let source = FakeMeetingSource()
  let writer: FakeMeetingWriter
  let audio: FakeAudio
  let spool = MeetingSpool(folder: nil, seal: Plain())
  let options = MeetingOptions(defaults: nil)
  private(set) var isAwake = false
  private(set) var desk: MeetingDesk!
  private var word: Int16 = 0

  init(
    _ audio: FakeAudio = FakeAudio(), _ writer: FakeMeetingWriter = FakeMeetingWriter()
  ) async throws {
    (self.audio, self.writer) = (audio, writer)
    (demo, workspace) = try await open()
    await demo.daemon.turn { $0.meetings = FakeMeetings() }
    desk = another { [spool] in spool }
    await desk.start(with: demo.client)
  }

  /// As after another start of the app.
  func another(_ spool: @escaping @MainActor @Sendable () throws -> MeetingSpool) -> MeetingDesk {
    MeetingDesk(
      gear: MeetingGear(
        source: source, writer: writer, microphone: audio, spool: spool,
        openSettings: {}, keepsAwake: { [weak self] in self?.isAwake = $0 }),
      options: options, clock: QuickClock(times: 1000))
  }

  /// The bots' name of the one that goes on.
  func begun() async throws -> MeetingId {
    try await eventually("it has begun") { desk.now?.meeting.remote != nil }
    return try #require(desk.now?.meeting.remote)
  }

  /// Two more seconds of sound, right after those before.
  func hears() throws {
    let began = try #require(desk.now?.meeting.startedAt)
    word += 1
    source.hears(word, until: began.addingTimeInterval(2 * Double(word)))
  }

  func record() async -> MeetingRecord? { await demo.daemon.meetings.all.first }
  func lines() async -> [String] {
    guard let id = await record()?.id else { return [] }
    return await demo.daemon.meetings.lines[id]?.map(\.text) ?? []
  }
}

@MainActor @Suite(.timeLimit(.minutes(5))) struct MeetingDeskTests {
  @Test func aMeetingIsHeardWrittenAndEnded() async throws {
    let bureau = try await Bureau()
    let desk = try #require(bureau.desk)
    try await desk.begin(title: " Kitchen ", wish: "Only what costs money")
    #expect(desk.isOn && bureau.isAwake && bureau.source.starts == [[.room]])
    try bureau.hears()
    try bureau.hears()
    try await eventually("the lines are with the bots, live") {
      await bureau.lines() == ["word 1", "word 2"]
    }
    let record = try #require(await bureau.record())
    #expect(record.title == "Kitchen" && record.sound == .microphone && record.state == .taking)
    #expect(record.bot == "poppy")

    await desk.end()
    try await eventually("the bots know that it is over") { await bureau.record()?.state == .ended }
    try await eventually("nothing is left here") { bureau.spool.all().isEmpty }
    #expect(desk.now == nil && !bureau.isAwake && desk.kept.isEmpty && desk.leftOver == 0)
    let said = await bureau.demo.daemon.messages.filter { $0.threadId == record.threadId }
    #expect(
      said.filter { $0.role == .owner }.map { MarkedText.words(of: $0.blocks) } == [
        "Only what costs money"
      ])
  }

  @Test func inATalkItIsTheMeetingOfThatTalk() async throws {
    let bureau = try await Bureau()
    let talk = try #require(await bureau.demo.daemon.threads.first)
    bureau.options.hearsMac = true
    try await bureau.desk.begin(in: talk.id)
    #expect(bureau.source.starts == [[.room, .mac]])
    try await eventually("it has begun") { await bureau.record()?.threadId == talk.id }
    #expect(await bureau.record()?.sound == .both)
    await #expect(throws: MeetingDesk.No.busy) { try await bureau.desk.begin() }
    #expect(bureau.source.isOn, "the first one goes on")
  }

  @Test func withoutTheMicrophoneItSaysWhyAndListensToNothing() async throws {
    let bureau = try await Bureau(FakeAudio(permission: .denied))
    var isShown = false
    bureau.desk.onProblem = { isShown = true }
    await #expect(throws: MeetingDesk.No.refused) { try await bureau.desk.begin() }
    #expect(bureau.desk.problem == .refused && isShown)
    #expect(!bureau.desk.isOn && bureau.source.starts.isEmpty)
    #expect(await bureau.record() == nil)
  }

  @Test func aMacThatCannotWriteItDownSaysSo() async throws {
    let bureau = try await Bureau(FakeAudio(), FakeMeetingWriter([:], .unsupportedLocale))
    await #expect(throws: MeetingDesk.No.unsupported) { try await bureau.desk.begin() }
    #expect(bureau.source.starts.isEmpty)
  }

  @Test func aBotBeginsAndEndsItWhenTheOwnerAsks() async throws {
    let bureau = try await Bureau()
    let talk = try #require(await bureau.demo.daemon.threads.first)
    let begun = await bureau.desk.answer(
      MeetingAsked(askId: "a", what: .start, threadId: talk.id, title: "Club", sound: .both))
    let id = try #require(begun.meetingId)
    #expect(begun.reason == nil && bureau.desk.now?.meeting.remote == id)
    #expect(await bureau.record()?.title == "Club")
    let second = await bureau.desk.answer(
      MeetingAsked(askId: "b", what: .start, threadId: talk.id))
    #expect(second == MeetingSaid(askId: "b", reason: .busy))
    // The daemon names the one that the talk may see. With no name there is none, and this one goes on.
    #expect(
      await bureau.desk.answer(MeetingAsked(askId: "n", what: .stop))
        == MeetingSaid(askId: "n", reason: MeetingSaid.Reason.none))
    #expect(bureau.source.isOn)
    #expect(
      await bureau.desk.answer(MeetingAsked(askId: "c", what: .stop, meetingId: id))
        == MeetingSaid(askId: "c", meetingId: id))
    #expect(!bureau.source.isOn)
    // Until the bots have the last of it, this Mac still knows the meeting and says once more that it has ended.
    try await eventually("it is over") { bureau.desk.now == nil && bureau.spool.all().isEmpty }
    #expect(
      await bureau.desk.answer(MeetingAsked(askId: "d", what: .stop, meetingId: id))
        == MeetingSaid(askId: "d", reason: MeetingSaid.Reason.none))
  }

  /// The word was on its way for so long that the owner is in the next meeting by now.
  @Test func aLateStopLeavesTheNextMeetingAlone() async throws {
    let bureau = try await Bureau()
    try await bureau.desk.begin()
    let first = try await bureau.begun()
    await bureau.desk.end()
    try await eventually("it is over") { bureau.desk.now == nil && bureau.spool.all().isEmpty }
    try await bureau.desk.begin()
    let second = try await bureau.begun()
    let late = await bureau.desk.answer(
      MeetingAsked(askId: "a", what: .stop, meetingId: first))
    #expect(late == MeetingSaid(askId: "a", reason: MeetingSaid.Reason.none))
    #expect(bureau.desk.now?.meeting.remote == second && bureau.source.isOn)
    let right = await bureau.desk.answer(
      MeetingAsked(askId: "b", what: .stop, meetingId: second))
    #expect(right == MeetingSaid(askId: "b", meetingId: second) && !bureau.source.isOn)
  }

  /// The Mac was not connected when the owner ended it on the phone. The answer to its next lines says so.
  @Test func aStopThatWasMissedComesWithTheNextLines() async throws {
    let bureau = try await Bureau()
    try await bureau.desk.begin()
    let id = try await bureau.begun()
    await bureau.demo.daemon.turn { $0.meetings.stops.insert(id) }
    try bureau.hears()
    try await eventually("it stops") { bureau.desk.now == nil && !bureau.source.isOn }
    try await eventually("nothing is lost") { await bureau.lines() == ["word 1"] }
  }

  /// The owner takes longer for the question of macOS than anybody waits. They ask once all the same.
  @Test func theFirstRequestGoesOnWhenTheOwnerHasAllowedIt() async throws {
    let audio = FakeAudio(permission: .notAsked)
    audio.holdsAnswer()
    let bureau = try await Bureau(audio)
    await #expect(throws: MeetingDesk.No.waiting) { try await bureau.desk.begin(title: "Club") }
    #expect(bureau.source.starts.isEmpty && bureau.desk.problem == .waiting)
    audio.answers()
    try await eventually("it begins") { bureau.desk.now?.meeting.title == "Club" }
    #expect(bureau.source.isOn && bureau.desk.problem == nil)
  }

  @Test func aNoToTheQuestionBeginsNothing() async throws {
    let audio = FakeAudio(permission: .notAsked, allows: false)
    audio.holdsAnswer()
    let bureau = try await Bureau(audio)
    await #expect(throws: MeetingDesk.No.waiting) { try await bureau.desk.begin() }
    audio.answers()
    try await eventually("it says why") { bureau.desk.problem == .refused }
    #expect(bureau.source.starts.isEmpty && !bureau.desk.isOn)
  }

  @Test func aLongTitleHoldsUpNoMeeting() async throws {
    let bureau = try await Bureau()
    try await bureau.desk.begin(title: String(repeating: "a", count: 201))
    _ = try await bureau.begun()
    #expect(await bureau.record()?.title == String(repeating: "a", count: 200))
    // A letter of several signs is not cut in the middle.
    let family = MeetingDesk.short(String(repeating: "👩‍👩‍👧", count: 50))
    #expect(family.count == 40 && family.unicodeScalars.count == 200)
  }

  /// The Keychain was shut as the owner deleted it, or the app ended in between.
  @Test func whatCouldNotBeForgottenAtOnceGoesWithTheNextStart() async throws {
    let bureau = try await Bureau()
    bureau.options.keepsSound = true
    try await bureau.desk.begin()
    let id = try await bureau.begun()
    try bureau.hears()
    await bureau.desk.end()
    try await eventually("its sound is kept") { bureau.desk.kept[id] != nil }
    let shut = bureau.another { throw Shut() }
    await shut.start(with: bureau.demo.client)
    await shut.forget([id])
    #expect(bureau.options.toForget == [id] && !bureau.spool.all().isEmpty)
    let next = bureau.another { [spool = bureau.spool] in spool }
    await next.start(with: bureau.demo.client)
    #expect(bureau.spool.all().isEmpty && bureau.options.toForget.isEmpty && next.kept.isEmpty)
  }

  @Test func anEndOnThePhoneStopsTheMicrophoneHere() async throws {
    let bureau = try await Bureau()
    try await bureau.desk.begin()
    try await eventually("it has begun") { bureau.desk.now?.meeting.remote != nil }
    await bureau.demo.daemon.endMeeting(try #require(bureau.desk.now?.meeting.remote))
    try bureau.hears()
    try await eventually("it stops") { bureau.desk.now == nil && !bureau.source.isOn }
  }

  @Test func whatWasDeletedElsewhereIsGoneHere() async throws {
    let bureau = try await Bureau()
    bureau.options.keepsSound = true
    try await bureau.desk.begin()
    try await eventually("it has begun") { bureau.desk.now?.meeting.remote != nil }
    await bureau.demo.daemon.deleteMeeting(try #require(bureau.desk.now?.meeting.remote))
    try bureau.hears()
    try await eventually("it is gone") { bureau.desk.now == nil && bureau.spool.all().isEmpty }
    #expect(!bureau.source.isOn && bureau.desk.kept.isEmpty)
  }

  @Test func theSoundIsKeptOnlyWhereTheOwnerWantsItAndGoesWithOneTap() async throws {
    let bureau = try await Bureau()
    bureau.options.keepsSound = true
    try await bureau.desk.begin()
    try bureau.hears()
    await bureau.desk.end()
    try await eventually("it is kept") { !bureau.desk.kept.isEmpty }
    let id = try #require(await bureau.record()?.id)
    let file = try await bureau.desk.soundFile(of: id)
    #expect(file.prefix(4) == Data("RIFF".utf8) && file.count == 44 + 4 * SoundPiece.rate)
    bureau.desk.dropSound(of: id)
    #expect(bureau.desk.kept.isEmpty && bureau.spool.all().isEmpty)
    await #expect(throws: (any Error).self) { try await bureau.desk.soundFile(of: id) }
  }

  @Test func aMacThatIsUnpairedKeepsNothing() async throws {
    let bureau = try await Bureau()
    bureau.options.keepsSound = true
    try await bureau.desk.begin()
    try bureau.hears()
    try await eventually("a line is here") { bureau.desk.now?.meeting.count == 1 }
    await bureau.desk.wipe()
    #expect(bureau.desk.now == nil && !bureau.source.isOn && !bureau.isAwake)
    #expect(bureau.spool.all().isEmpty && bureau.desk.kept.isEmpty)
  }
}

@MainActor @Suite struct MeetingPageTests {
  @Test func eachPointLeadsToItsPlace() async throws {
    let (demo, workspace) = try await open()
    defer { withExtendedLifetime(demo) {} }
    let list = MeetingsModel(workspace: workspace)
    await list.load()
    #expect(list.meetings?.map(\.state) == [.ended, .written] && !list.hasMore)
    let model = MeetingModel("mtg_kitchen", workspace: workspace)
    await model.load()
    let notes = try #require(model.meeting?.notes)
    let points =
      notes.decisions.map(\.lines) + notes.tasks.map(\.lines) + notes.questions.map(\.lines)
    #expect(points.allSatisfy { model.place(of: $0) != nil })
    #expect(model.place(of: [3, 2])?.n == 2 && model.place(of: [99]) == nil)

    await demo.daemon.deleteMeeting("mtg_kitchen")
    await model.load()
    #expect(model.isGone && model.meeting == nil && model.lines.isEmpty)
  }

  @Test func thePagesAreRegisteredAndOpenByTheirNames() async throws {
    let (demo, workspace) = try await open()
    defer { withExtendedLifetime(demo) {} }
    let stage = Stage(host: workspace, catalog: Catalog(registrations))
    #expect(stage.catalog.hasSurface(MeetingsSurface.id))
    #expect(stage.catalog.hasSurface(MeetingSurface.id))
    #expect(MeetingSurface.route("mtg_1").parameters == ["id": "mtg_1"])
  }

  @Test func timesAndTasksAreSaidInPlainWords() {
    #expect(MeetingWords.clock(0) == "0:00" && MeetingWords.clock(65_900) == "1:05")
    #expect(MeetingWords.clock(3_725_000) == "1:02:05")
    let whole = MeetingTask(text: "Send the drawing", who: "Kim", due: "Friday", lines: [1])
    #expect(MeetingWords.task(whole) == "Send the drawing (Kim, Friday)")
    #expect(MeetingWords.task(MeetingTask(text: "Ask", lines: [])) == "Ask")
    let all: [MeetingDesk.No] = [.waiting, .refused, .busy, .unsupported, .noRoom, .failed]
    #expect(Set(all.map(MeetingWords.problem)).count == all.count)
  }

  @Test func theOptionsStayOnThisMac() throws {
    let name = "meetings-\(UUID().uuidString)"
    let defaults = try #require(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    let options = MeetingOptions(defaults: defaults)
    #expect(!options.hearsMac && !options.keepsSound, "neither is on by itself")
    options.hearsMac = true
    options.toForget = ["mtg_1"]
    #expect(MeetingOptions(defaults: defaults).hearsMac)
    #expect(MeetingOptions(defaults: defaults).toForget == ["mtg_1"])
  }
}
