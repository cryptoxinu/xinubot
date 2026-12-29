import Foundation
import Synchronization
import Testing
import XinuSpeechTesting

@testable import XinuSpeech

/// Sleeps a thousandth of what is asked.
private struct BriskClock: Clock {
  private let base = ContinuousClock()
  var now: ContinuousClock.Instant { base.now }
  var minimumResolution: Duration { base.minimumResolution }
  func sleep(until deadline: ContinuousClock.Instant, tolerance: Duration?) async throws {
    try await base.sleep(for: base.now.duration(to: deadline) / 1000)
  }
}

/// Every byte turned round, so that a plain one is found out.
private struct Turned: SoundSeal {
  struct Wrong: Error {}
  var mark: UInt8 = 0x5a
  func seal(_ data: Data) -> Data { Data([mark]) + data.map { ~$0 } }
  func open(_ data: Data) throws -> Data {
    guard data.first == mark else { throw Wrong() }
    return Data(data.dropFirst().map { ~$0 })
  }
}

/// A disk that is full now and then. `records`: only what is small still goes wrong, and sound fits.
private final class Tight: SoundSeal {
  enum Refuses { case nothing, records, everything }
  struct Full: Error {}
  private let refuses = Mutex(Refuses.nothing)
  func refuses(_ what: Refuses) { refuses.withLock { $0 = what } }
  func seal(_ data: Data) throws -> Data {
    let isRecord = data.first == UInt8(ascii: "{")
    switch refuses.withLock({ $0 }) {
    case .everything: throw Full()
    case .records where isRecord: throw Full()
    default: return Turned().seal(data)
    }
  }
  func open(_ data: Data) throws -> Data { try Turned().open(data) }
}

private let start = Date(timeIntervalSince1970: 1_800_000_000)
private func at(_ seconds: Double) -> Date { start.addingTimeInterval(seconds) }

@Suite struct MeetingSoundTests {
  private func chunk(_ word: Int16, _ seconds: Double, until end: Double) -> SoundChunk {
    SoundChunk(
      who: .room, samples: Array(repeating: word, count: Int(seconds * Double(SoundPiece.rate))),
      ended: at(end))
  }

  @Test func smallChunksBecomeEvenPieces() {
    var packer = SoundPacker(who: .room, began: start)
    var pieces: [SoundPiece] = []
    for step in 1...50 { pieces += packer.take(chunk(1, 0.1, until: Double(step) / 10)) }
    #expect(pieces.map(\.at) == [0, 2_000])
    #expect(pieces.allSatisfy { $0.ends - $0.at == SoundPacker.length })
    let rest = packer.rest()
    #expect(rest.map(\.at) == [4_000] && rest.first?.ends == 5_000)
    #expect(packer.rest().isEmpty)
  }

  @Test func afterAGapANewPieceBeginsAtItsOwnTime() {
    var packer = SoundPacker(who: .room, began: start)
    #expect(packer.take(chunk(1, 1, until: 1)).isEmpty)
    let pieces = packer.take(chunk(2, 2, until: 62))
    #expect(pieces.map(\.at) == [0, 60_000])
    #expect(pieces.map { $0.samples.first } == [1, 2])
  }

  @Test func aMacThatPlaysNothingFillsNoDisk() {
    var packer = SoundPacker(who: .mac, began: start)
    #expect(packer.take(chunk(0, 10, until: 10)).isEmpty && packer.rest().isEmpty)
    #expect(packer.take(chunk(3, 2, until: 12)).map(\.at) == [10_000])
  }

  private func words(_ who: HeardBy, _ at: Int, _ text: String) -> HeardWords {
    HeardWords(who: who, at: at, until: at + 2_000, text: text)
  }

  @Test func bothSourcesComeInOneOrderAndTheEchoStaysOut() {
    var waiting = [
      words(.room, 9_000, "Then let us begin"),
      words(.mac, 1_000, "The oven could go under the window"),
      words(.room, 1_500, "the oven could go under the window"),
      words(.room, 1_200, "I like the lamp much better there"),
    ]
    let order = HeardOrder(isBoth: true)
    #expect(order.settled(&waiting, now: 5_000).isEmpty, "the other source may still say something")
    let first = order.settled(&waiting, now: 12_000)
    #expect(
      first.map(\.text) == [
        "The oven could go under the window", "I like the lamp much better there",
      ])
    #expect(order.settled(&waiting, now: nil).map(\.text) == ["Then let us begin"])
    #expect(waiting.isEmpty)
  }

  @Test func aShortAnswerIsNoEchoOfAnotherOne() {
    var waiting = [words(.mac, 0, "yes that is right"), words(.room, 500, "no")]
    #expect(HeardOrder(isBoth: true).settled(&waiting, now: nil).count == 2)
  }

  /// One other word can turn a decision round, so only the very same words at the very same time are an echo.
  @Test func whoSaysNoWithTheSameWordsIsHeard() {
    for (at, text) in [
      (1_500, "We should not sign today"), (1_500, "we should sign"),
      (9_000, "We should sign today"),
    ] {
      var waiting = [words(.mac, 1_000, "We should sign today"), words(.room, at, text)]
      let all = HeardOrder(isBoth: true).settled(&waiting, now: nil)
      #expect(all.map(\.text) == ["We should sign today", text])
    }
  }

  @Test func anEchoThatIsCutElsewhereIsStillOne() {
    var waiting = [
      HeardWords(who: .mac, at: 0, until: 1_000, text: "We should."),
      HeardWords(who: .mac, at: 1_200, until: 2_000, text: "Sign today."),
      HeardWords(who: .room, at: 200, until: 2_200, text: "We should sign today"),
    ]
    let all = HeardOrder(isBoth: true).settled(&waiting, now: nil)
    #expect(all.map(\.who) == [.mac, .mac])
  }

  /// What the system gave right before the end is still on its way then.
  @Test func atTheEndEverythingHasArrived() async {
    let (sounds, sound) = AsyncStream<SoundChunk>.makeStream()
    let feed = SoundFeed<[Float]>(of: .room, into: sound) { ($0, Double(SoundPiece.rate)) }
    for _ in 0..<200 { feed.take(Array(repeating: 0.5, count: 160)) }
    await feed.end()
    sound.finish()
    var count = 0
    for await chunk in sounds { count += chunk.samples.count }
    #expect(count == 200 * 160)
  }
}

@Suite final class MeetingSpoolTests {
  private let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
  deinit { try? FileManager.default.removeItem(at: folder) }

  private func piece(_ word: Int16, _ who: HeardBy = .room, at time: Int) -> SoundPiece {
    SoundPiece(who: who, at: time, samples: Array(repeating: word, count: 2 * SoundPiece.rate))
  }

  @Test func whatLiesOnTheDiskIsSealed() throws {
    let spool = MeetingSpool(folder: folder, seal: Turned())
    let meeting = TakenMeeting(startedAt: start, title: "Kitchen plans")
    #expect(spool.save(meeting))
    spool.keep(piece(7, at: 0), of: meeting.id)
    let files = try #require(
      FileManager.default.enumerator(at: folder, includingPropertiesForKeys: nil)
    )
    .compactMap { $0 as? URL }.filter { !$0.hasDirectoryPath }
    #expect(files.count == 2)
    for file in files {
      let data = try Data(contentsOf: file)
      #expect(data.range(of: Data("Kitchen".utf8)) == nil)
      #expect(data.range(of: piece(7, at: 0).bytes.prefix(64)) == nil)
    }
    #expect(spool.all() == [meeting])
    #expect(spool.piece(at: 0, of: .room, in: meeting.id) == piece(7, at: 0))
  }

  @Test func whatNoKeyOpensAnyMoreGoes() throws {
    let meeting = TakenMeeting(startedAt: start)
    #expect(MeetingSpool(folder: folder, seal: Turned()).save(meeting))
    let other = MeetingSpool(folder: folder, seal: Turned(mark: 0x11))
    #expect(other.all().isEmpty)
    #expect(try FileManager.default.contentsOfDirectory(atPath: folder.path).isEmpty)
  }

  @Test func theSoundIsOneFileWithBothSourcesInIt() throws {
    let spool = MeetingSpool(folder: folder, seal: Turned())
    let meeting = TakenMeeting(startedAt: start, sources: [.room, .mac], keepsSound: true)
    #expect(spool.save(meeting))
    for (word, who, time) in [(100, HeardBy.room, 0), (30, .mac, 1_000), (50, .room, 12_000)] {
      spool.keep(piece(Int16(word), who, at: time), of: meeting.id)
    }
    var file = Data()
    try spool.sound(of: meeting) { file.append($0) }
    #expect(file.prefix(4) == Data("RIFF".utf8))
    #expect(file.count == 44 + 14 * SoundPiece.rate * 2)
    func sample(_ seconds: Double) -> Int16 {
      let place = 44 + Int(seconds * Double(SoundPiece.rate)) * 2
      return Int16(bitPattern: UInt16(file[place]) | UInt16(file[place + 1]) << 8)
    }
    #expect([0.5, 1.5, 2.5, 6, 13].map(sample) == [100, 130, 30, 0, 50])
  }
}

@MainActor @Suite struct MeetingTakerTests {
  /// One Mac with one meeting. What it says of the meeting is kept, and its time is set by hand.
  private final class Mac: Sendable {
    let source = FakeMeetingSource()
    let writer: FakeMeetingWriter
    let spool: MeetingSpool
    let taker: MeetingTaker
    private let told: Told
    private let time: Time

    private final class Told: Sendable { let all = Mutex<[MeetingNow]>([]) }
    private final class Time: Sendable { let now = Mutex(start) }

    init(
      _ spool: MeetingSpool = MeetingSpool(folder: nil, seal: Turned()),
      _ writer: FakeMeetingWriter = FakeMeetingWriter(), at seconds: Double = 0
    ) {
      let (told, time) = (Told(), Time())
      time.now.withLock { $0 = at(seconds) }
      (self.spool, self.writer, self.told, self.time) = (spool, writer, told, time)
      taker = MeetingTaker(
        spool: spool, source: source, writer: writer, clock: BriskClock(),
        now: { time.now.withLock { $0 } },
        tell: { now in told.all.withLock { $0.append(now) } })
    }

    var last: MeetingNow? { told.all.withLock { $0.last } }
    var texts: [String] { last?.meeting.lines.map(\.text) ?? [] }
    var troubles: [MeetingNow.Trouble] { told.all.withLock { $0.compactMap(\.trouble) } }
    func passes(to seconds: Double) { time.now.withLock { $0 = at(seconds) } }
    func hears(_ word: Int16, by who: HeardBy = .room, until seconds: Double) {
      passes(to: seconds)
      source.hears(word, by: who, until: at(seconds))
    }
  }

  @Test func whatIsSaidIsWrittenDownAndItsSoundThrownAway() async throws {
    let mac = Mac()
    let meeting = TakenMeeting(startedAt: start)
    try await mac.taker.begin(meeting)
    for step in 1...3 { mac.hears(Int16(step), until: Double(step) * 2) }
    try await eventually("three lines") { mac.texts == ["word 1", "word 2", "word 3"] }
    #expect(mac.last?.meeting.lines.map(\.at) == [0, 2_000, 4_000])
    #expect(mac.last?.isListening == true)
    await mac.taker.end()
    #expect(!mac.source.isOn, "the microphone goes off first")
    try await eventually("all is written") { mac.last?.meeting.isWritten == true }
    #expect(mac.last?.meeting.lines.map(\.n) == [1, 2, 3])
    #expect(mac.spool.pieces(of: .room, in: meeting.id).isEmpty)
  }

  /// Also the last of it, which came just before the end and had not been taken yet.
  @Test func theSoundStaysWhereTheOwnerWantsIt() async throws {
    let mac = Mac()
    let meeting = TakenMeeting(startedAt: start, keepsSound: true)
    try await mac.taker.begin(meeting)
    mac.hears(1, until: 2)
    mac.hears(2, until: 4)
    await mac.taker.end()
    try await eventually("all is written") { mac.last?.meeting.isWritten == true }
    #expect(mac.spool.pieces(of: .room, in: meeting.id) == [0, 2_000])
    #expect(mac.texts == ["word 1", "word 2"])
  }

  @Test func aBeginningWithoutSoundLeavesNothing() async throws {
    let mac = Mac()
    mac.source.fails(true)
    await #expect(throws: (any Error).self) {
      try await mac.taker.begin(TakenMeeting(startedAt: start))
    }
    #expect(mac.spool.all().isEmpty)
    #expect(await mac.taker.current == nil)
  }

  private final class Folder {
    let url = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    deinit { try? FileManager.default.removeItem(at: url) }
  }

  /// The words of a sound are in no record that the disk has taken, so after a crash that sound is all there is of them.
  @Test func aRecordThatTheDiskDoesNotTakeCostsNoWord() async throws {
    let (folder, disk) = (Folder(), Tight())
    let before = Mac(MeetingSpool(folder: folder.url, seal: disk))
    let meeting = TakenMeeting(startedAt: start)
    try await before.taker.begin(meeting)
    before.hears(1, until: 2)
    try await eventually("the first line") { before.texts == ["word 1"] }
    disk.refuses(.records)
    before.hears(2, until: 4)
    try await eventually("the second line") { before.texts == ["word 1", "word 2"] }
    #expect(before.troubles.contains(.noRoom), "nobody was told")

    // Another process, which finds only what lies on the disk.
    let after = Mac(MeetingSpool(folder: folder.url, seal: Turned()), at: 5)
    await after.taker.resume()
    try await eventually("both are there") { after.texts == ["word 1", "word 2"] }
  }

  @Test func anEndWithNoRoomSurvivesAnotherProcess() async throws {
    let (folder, disk) = (Folder(), Tight())
    let before = Mac(MeetingSpool(folder: folder.url, seal: disk))
    let meeting = TakenMeeting(startedAt: start)
    try await before.taker.begin(meeting)
    before.hears(1, until: 2)
    try await eventually("the first line") { before.texts == ["word 1"] }
    disk.refuses(.everything)
    await before.taker.end()
    let after = Mac(MeetingSpool(folder: folder.url, seal: Turned()), at: 4)
    await after.taker.resume()
    #expect(!after.source.isOn && after.source.starts.isEmpty)
    #expect(await after.taker.current == nil)
    try await eventually("the end is written") { after.last?.meeting.isWritten == true }
    #expect(after.texts == ["word 1"])
    await before.taker.forget(meeting.id)
  }

  @Test func whatAFullDiskDoesNotTakeIsHeldAndLiesThereLater() async throws {
    let (folder, disk) = (Folder(), Tight())
    let mac = Mac(MeetingSpool(folder: folder.url, seal: disk))
    let meeting = TakenMeeting(startedAt: start, keepsSound: true)
    try await mac.taker.begin(meeting)
    disk.refuses(.everything)
    mac.hears(1, until: 2)
    mac.hears(2, until: 4)
    try await eventually("both lines") { mac.texts == ["word 1", "word 2"] }
    #expect(mac.last?.trouble == .noRoom)
    disk.refuses(.nothing)
    let onDisk = MeetingSpool(folder: folder.url, seal: Turned())
    try await eventually("all of it is on the disk") {
      onDisk.all().first?.lines.count == 2
        && onDisk.pieces(of: .room, in: meeting.id) == [0, 2_000]
    }
    try await eventually("nothing is wrong any more") { mac.last?.trouble == nil }
  }

  @Test func aDiskThatTakesNothingBeginsNoMeeting() async throws {
    let (folder, disk) = (Folder(), Tight())
    disk.refuses(.everything)
    let mac = Mac(MeetingSpool(folder: folder.url, seal: disk))
    await #expect(throws: (any Error).self) {
      try await mac.taker.begin(TakenMeeting(startedAt: start))
    }
    #expect(!mac.source.isOn && mac.spool.all().isEmpty)
  }

  @Test func soundThatCannotBeReadLeavesAMarkAndNotASilence() async throws {
    let folder = Folder()
    let before = Mac(
      MeetingSpool(folder: folder.url, seal: Turned()), FakeMeetingWriter([:], .downloading))
    let meeting = TakenMeeting(startedAt: start)
    try await before.taker.begin(meeting)
    for step in 1...3 { before.hears(Int16(step), until: Double(step) * 2) }
    try await eventually("three pieces") {
      before.spool.pieces(of: .room, in: meeting.id).count == 3
    }
    await before.taker.sleep()
    let files = try #require(
      FileManager.default.enumerator(at: folder.url, includingPropertiesForKeys: nil))
    let second = try #require(
      files.compactMap { $0 as? URL }.first { $0.lastPathComponent == "room-2000" })
    try Data([1, 2, 3]).write(to: second)

    let after = Mac(MeetingSpool(folder: folder.url, seal: Turned()), at: 8)
    await after.taker.resume()
    try await eventually("the others are there") {
      after.texts == ["word 1", MeetingTaker.gap, "word 3"]
    }
  }

  @Test func whenTheSoundOfTheMacIsNotHeardItSaysSoAtOnce() async throws {
    let mac = Mac()
    try await mac.taker.begin(TakenMeeting(startedAt: start, sources: [.room, .mac]))
    #expect(mac.last?.trouble == nil)
    mac.source.misses([.mac])
    try await eventually("it says so") { mac.last?.trouble == .noMacSound }
    #expect(mac.last?.isListening == true, "the room is still heard")
    mac.source.misses([])
    try await eventually("it is heard again") { mac.last?.trouble == nil }
  }

  /// The owner ended another one on the phone, and the word of it came late.
  @Test func theEndOfOneMeetingDoesNotEndTheNext() async throws {
    let mac = Mac()
    let meeting = TakenMeeting(startedAt: start)
    try await mac.taker.begin(meeting)
    await mac.taker.end(UUID())
    #expect(mac.source.isOn)
    await mac.taker.end(meeting.id)
    #expect(!mac.source.isOn)
  }

  /// The model was not there yet, and then the app crashed.
  @Test func afterACrashNothingIsMissing() async throws {
    let folder = Folder()
    let spool = MeetingSpool(folder: folder.url, seal: Turned())
    let before = Mac(spool, FakeMeetingWriter([:], .downloading))
    let meeting = TakenMeeting(startedAt: start)
    try await before.taker.begin(meeting)
    before.hears(1, until: 2)
    before.hears(2, until: 4)
    try await eventually("both pieces are kept") {
      spool.pieces(of: .room, in: meeting.id).count == 2
    }
    #expect(before.troubles.allSatisfy { $0 == .noModel } && before.texts.isEmpty)

    // Another one on the same folder: what was only in memory is gone.
    let after = Mac(MeetingSpool(folder: folder.url, seal: Turned()), at: 60)
    await after.taker.resume()
    #expect(!after.source.isOn && after.last?.needsResume == true)
    await after.taker.sleep()
    await after.taker.wake()
    #expect(after.source.starts.isEmpty)
    await after.taker.resumeRecording(meeting.id)
    #expect(after.source.isOn, "it goes on only after a tap")
    after.hears(3, until: 62)
    try await eventually("all three") { after.texts == ["word 1", "word 2", "word 3"] }
    #expect(after.last?.meeting.lines.map(\.at) == [0, 2_000, 60_000])
  }

  @Test func oneThatBrokeOffLongAgoIsOver() async throws {
    let spool = MeetingSpool(folder: nil, seal: Turned())
    let before = Mac(spool, FakeMeetingWriter([:], .downloading))
    let meeting = TakenMeeting(startedAt: start)
    try await before.taker.begin(meeting)
    before.hears(1, until: 2)
    try await eventually("it is kept") { !spool.pieces(of: .room, in: meeting.id).isEmpty }

    let after = Mac(spool, at: 4 * 3600)
    await after.taker.resume()
    try await eventually("it is written") { after.last?.meeting.isWritten == true }
    #expect(!after.source.isOn && after.source.starts.isEmpty)
    #expect(after.last?.meeting.endedAt == at(2), "it ended when it was last heard")
    #expect(after.texts == ["word 1"])
  }

  @Test func aSleepingMacGoesOnWhenItWakes() async throws {
    let mac = Mac()
    try await mac.taker.begin(TakenMeeting(startedAt: start))
    mac.hears(1, until: 2)
    try await eventually("the first line") { mac.texts.count == 1 }
    await mac.taker.sleep()
    #expect(!mac.source.isOn && mac.last?.isListening == false)
    mac.passes(to: 600)
    await mac.taker.wake()
    #expect(mac.source.isOn)
    mac.hears(2, until: 602)
    try await eventually("the second line") { mac.texts == ["word 1", "word 2"] }
    #expect(mac.last?.meeting.lines.last?.at == 600_000)
  }

  @Test func aMicrophoneThatGoesIsLookedForAgain() async throws {
    let mac = Mac()
    try await mac.taker.begin(TakenMeeting(startedAt: start))
    mac.source.fails(true)
    mac.source.breaksOff()
    try await eventually("it says so") { mac.last?.trouble == .deaf }
    mac.source.fails(false)
    try await eventually("it listens again") { mac.source.isOn && mac.last?.isListening == true }
    #expect(mac.last?.trouble == nil && mac.last?.meeting.endedAt == nil)
  }

  @Test func whenNobodySpeaksForLongItIsOver() async throws {
    let mac = Mac(MeetingSpool(folder: nil, seal: Turned()), FakeMeetingWriter([9: ""]))
    try await mac.taker.begin(TakenMeeting(startedAt: start))
    mac.hears(1, until: 2)
    try await eventually("the first line") { mac.texts.count == 1 }
    let late = MeetingTaker.quiet + 60
    mac.hears(9, until: late)
    try await eventually("the noise is read") {
      mac.last?.meeting.through["room"] == Int(late * 1000)
    }
    #expect(mac.last?.meeting.endedAt == nil)
    mac.hears(9, until: late + 2)
    try await eventually("it is over") { mac.last?.meeting.isWritten == true }
    #expect(mac.last?.meeting.endedAt == at(2) && !mac.source.isOn)
  }

  @Test func whatTheOwnerDeletesIsGoneHereToo() async throws {
    let mac = Mac()
    let meeting = TakenMeeting(startedAt: start, keepsSound: true)
    try await mac.taker.begin(meeting)
    mac.hears(1, until: 2)
    try await eventually("one line") { mac.texts.count == 1 }
    await mac.taker.forget(meeting.id)
    #expect(!mac.source.isOn && mac.spool.all().isEmpty)
    #expect(mac.spool.pieces(of: .room, in: meeting.id).isEmpty)
  }

  @Test func onlyWhatTheBotsHaveIsTakenOut() async throws {
    let mac = Mac()
    let meeting = TakenMeeting(startedAt: start)
    try await mac.taker.begin(meeting)
    mac.hears(1, until: 2)
    mac.hears(2, until: 4)
    try await eventually("two lines") { mac.texts.count == 2 }
    let left = await mac.taker.note(meeting.id) { $0.sent(through: 1) }
    #expect(left?.lines.map(\.n) == [2])
    mac.hears(3, until: 6)
    try await eventually("the next one") { mac.last?.meeting.lines.map(\.n) == [2, 3] }
  }
}
