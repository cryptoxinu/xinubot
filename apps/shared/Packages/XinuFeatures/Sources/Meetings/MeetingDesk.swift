import Foundation
import Observation
import XinuProtocol
import XinuSpeech
import XinuSync

/// Where the meetings of this Mac begin and end. It lives as long as the app, so closing a window or locking the app ends
/// nothing. What was heard goes to the bots line by line, and what they cannot be told now waits on this Mac.
@MainActor @Observable
public final class MeetingDesk {
  /// Why a meeting does not begin.
  public enum No: Error, Equatable, Sendable {
    /// macOS has its question on the screen.
    case waiting
    case refused, busy, unsupported, noRoom, failed
  }
  /// What was asked for while macOS still asks the owner.
  private struct Wanted {
    let thread: ThreadId?
    let title: String
    let sound: MeetingSound?
    let wish: String?
    let at: Date
  }

  /// The one that goes on, with how it goes.
  public private(set) var now: MeetingNow?
  /// Why the last try did not begin. It goes with the next one.
  public private(set) var problem: No?
  /// Meetings of before that still have something for the bots.
  public private(set) var leftOver = 0
  /// Those whose sound the owner keeps on this Mac, by the bots' name of the meeting.
  public private(set) var kept: [MeetingId: TakenMeeting] = [:]
  public let options: MeetingOptions

  @ObservationIgnored private let gear: MeetingGear
  @ObservationIgnored private let clock: any Clock<Duration>
  @ObservationIgnored private let date: @Sendable () -> Date
  @ObservationIgnored private weak var client: Client?
  @ObservationIgnored private var spool: MeetingSpool?
  @ObservationIgnored private var taker: MeetingTaker?
  /// The question of macOS is there once, however often somebody asks.
  @ObservationIgnored private var asking: Task<Bool, Never>?
  @ObservationIgnored private var isBeginning = false
  /// It begins by itself once the owner has said yes to macOS.
  @ObservationIgnored private var wanted: Wanted?
  @ObservationIgnored private var beginsLater: Task<Void, Never>?
  @ObservationIgnored private var posts: [UUID: Task<Void, Never>] = [:]
  /// Called when a meeting could not begin, so that somebody sees why.
  @ObservationIgnored public var onProblem: () -> Void = {}

  /// So long lines wait for others, and a daemon that is not there for the next try.
  private static let step: Duration = .seconds(5)
  private static let pauses: [Duration] = [.seconds(5), .seconds(15), .seconds(60)]
  /// Nobody said anything for so long: whether the owner ended it elsewhere is asked all the same.
  private static let looks: TimeInterval = 120
  private static let forTheOwner: Duration = .seconds(45)
  private static let forTheBots: Duration = .seconds(10)
  /// Whoever says yes later than this is not in that meeting any more.
  private static let stillWanted: TimeInterval = 600
  /// What the daemon takes as a title.
  static let longestTitle = 200

  public init(
    gear: MeetingGear, options: MeetingOptions, clock: any Clock<Duration> = ContinuousClock(),
    date: @escaping @Sendable () -> Date = { Date() }
  ) {
    self.gear = gear
    self.options = options
    self.clock = clock
    self.date = date
  }

  public var isOn: Bool { now != nil || isBeginning }

  /// Once, when the app has started. What broke off goes on, and what was not sent is sent.
  public func start(with client: Client) async {
    self.client = client
    guard let taker = try? take(), let spool else { return }
    // Before anything of it goes on or is sent.
    await forgetRest()
    await taker.resume()
    for meeting in spool.all() { follow(meeting) }
    for (id, meeting) in kept where await client.hasMeeting(id) == false {
      await drop(meeting.id, id)
    }
  }

  private func take() throws -> MeetingTaker {
    if let taker { return taker }
    let spool = try gear.spool()
    let taker = MeetingTaker(
      spool: spool, source: gear.source, writer: gear.writer, clock: clock, now: date
    ) { [weak self] now in Task { @MainActor [weak self] in self?.take(now) } }
    (self.spool, self.taker) = (spool, taker)
    return taker
  }

  // MARK: Begin and end

  /// `thread`: the talk whose notes they are, so that what was said there about them holds. Nil: a talk of its own.
  public func begin(
    in thread: ThreadId? = nil, title: String = "", sound: MeetingSound? = nil,
    wish: String? = nil
  ) async throws(No) {
    guard !isOn else { throw .busy }
    switch client?.phase {
    // This Mac belongs to no bots, so nobody would write any notes.
    case nil, .unpaired, .removing, .notRemoved: throw .failed
    case .starting, .locked, .open, .broken: break
    }
    isBeginning = true
    (problem, wanted) = (nil, nil)
    defer { isBeginning = false }
    do {
      try await mayListen()
      let locale = TalkSettings.language()
      switch await gear.writer.availability(for: locale) {
      case .unsupportedLocale, .unsupportedDevice: throw No.unsupported
      // The sound waits on this Mac until the model is there.
      case .ready, .needsDownload, .downloading, .microphoneDenied: break
      }
      let hearsMac = sound.map { $0 == .both } ?? options.hearsMac
      let meeting = TakenMeeting(
        startedAt: date(), title: Self.short(title),
        threadId: thread, sources: hearsMac ? [.room, .mac] : [.room],
        keepsSound: options.keepsSound, language: locale.identifier,
        wish: wish.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
          .flatMap { $0.isEmpty ? nil : $0 })
      try await take().begin(meeting)
      show(MeetingNow(meeting: meeting, isListening: true))
      follow(meeting)
    } catch {
      let no = error as? No ?? (error is MeetingTaker.Problem ? .noRoom : .failed)
      problem = no
      if no == .waiting {
        beginLater(Wanted(thread: thread, title: title, sound: sound, wish: wish, at: date()))
      }
      onProblem()
      throw no
    }
  }

  /// The first request goes on by itself when the owner has allowed the microphone, however long they took to find it.
  private func beginLater(_ wish: Wanted) {
    wanted = wish
    guard beginsLater == nil, let asking else { return }
    beginsLater = Task { [weak self] in
      let isAllowed = await asking.value
      guard let self else { return }
      (self.asking, beginsLater) = (nil, nil)
      guard let wanted, date().timeIntervalSince(wanted.at) < Self.stillWanted else { return }
      self.wanted = nil
      if isAllowed {
        try? await begin(
          in: wanted.thread, title: wanted.title, sound: wanted.sound, wish: wanted.wish)
      } else {
        problem = .refused
        onProblem()
      }
    }
  }

  /// No longer than the daemon takes it, and never cut inside a letter.
  static func short(_ title: String) -> String {
    var (short, count) = ("", 0)
    for letter in title.trimmingCharacters(in: .whitespacesAndNewlines) {
      count += letter.unicodeScalars.count
      guard count <= longestTitle else { break }
      short.append(letter)
    }
    return short
  }

  private func mayListen() async throws {
    switch gear.microphone.permission {
    case .granted: return
    case .denied: throw No.refused
    case .notAsked:
      let asking = asking ?? Task { [gear] in await gear.microphone.ask() }
      self.asking = asking
      let limit = Task { [clock] in try? await clock.sleep(for: Self.forTheOwner) }
      let said = await withTaskGroup(of: Bool?.self) { group in
        group.addTask { await asking.value }
        group.addTask {
          await limit.value
          return nil
        }
        // A task that waits for another does not end with its group, so the slower one is let go of here.
        let first = await group.next() ?? nil
        limit.cancel()
        return first
      }
      guard let said else { throw No.waiting }
      self.asking = nil
      if !said { throw No.refused }
    }
  }

  public func resumeRecording(_ id: UUID) async {
    guard now?.meeting.id == id, now?.needsResume == true else { return }
    await taker?.resumeRecording(id)
  }

  public func end() async {
    wanted = nil
    await taker?.end()
  }

  /// From a menu: begins, or ends the one that goes on.
  public func startOrEnd(in thread: ThreadId?) {
    Task { if now == nil { try? await begin(in: thread) } else { await end() } }
  }
  /// Why it did not begin, in one or two sentences.
  public static func words(_ no: No) -> String { MeetingWords.problem(no) }
  public func openSettings() { gear.openSettings() }
  public func seenProblem() { problem = nil }

  public func sleep() async { await taker?.sleep() }
  public func wake() async {
    // Behind the lock of the Mac its Keychain was shut, so what broke off could not be read yet.
    if taker == nil, let client { await start(with: client) } else { await forgetRest() }
    await taker?.wake()
  }

  /// This Mac belongs to no bots any more. Its key is gone, and so is all that was heard.
  public func wipe() async {
    for post in posts.values { post.cancel() }
    posts = [:]
    if let taker, let spool {
      await taker.end()
      for meeting in spool.all() { await taker.forget(meeting.id) }
    }
    (taker, spool, kept, problem, wanted) = (nil, nil, [:], nil, nil)
    options.toForget = []
    show(nil)
    count()
  }

  // MARK: What the taker says

  private func take(_ said: MeetingNow) {
    if said.meeting.endedAt == nil {
      if now == nil || now?.meeting.id == said.meeting.id { show(said) }
    } else if now?.meeting.id == said.meeting.id {
      show(nil)
    }
    follow(said.meeting)
  }

  private func show(_ next: MeetingNow?) {
    guard now != next else { return }
    let listens = next?.needsResume == false
    if (now?.needsResume == false) != listens {
      gear.keepsAwake(listens)
      EarSign.shared.set(.meeting, listens)
    }
    now = next
  }

  // MARK: To the bots

  /// One line of work for each meeting, for as long as something of it is not with the bots.
  private func follow(_ meeting: TakenMeeting) {
    if meeting.isSent {
      if let id = meeting.remote { kept[id] = meeting }
      return
    }
    guard posts[meeting.id] == nil else { return }
    posts[meeting.id] = Task { [weak self] in
      await self?.post(meeting.id)
      self?.posts[meeting.id] = nil
      self?.count()
    }
    count()
  }
  private func count() {
    let others = posts.keys.count { $0 != now?.meeting.id }
    if leftOver != others { leftOver = others }
  }

  private func post(_ id: UUID) async {
    var (fails, looked) = (0, date())
    while !Task.isCancelled, let taker, let meeting = await taker.note(id, { _ in }) {
      do {
        guard let client else { return }
        guard let remote = meeting.remote else {
          try await begin(meeting, at: client, taker)
          fails = 0
          continue
        }
        if let wish = meeting.wish, let thread = meeting.threadId {
          // The id of the meeting is that of its first operation, so the message has one of its own.
          try await client.tell(wish, in: thread, id: UUID(from: id))
          await taker.note(id) { $0.wish = nil }
        }
        if !meeting.lines.isEmpty || date().timeIntervalSince(looked) > Self.looks {
          let lines = meeting.lines.prefix(200)
          let answer = try await client.add(lines.map(MeetingLine.init), to: remote)
          looked = date()
          if let last = lines.last?.n { await taker.note(id) { $0.sent(through: last) } }
          // The owner ended it on another device while this Mac could not be asked.
          if answer.state != .taking || answer.stop == true, meeting.endedAt == nil {
            await taker.end(id)
          }
          fails = 0
          if meeting.lines.count > lines.count { continue }
        } else if meeting.isWritten {
          try await client.endMeeting(remote, at: meeting.endedAt ?? date())
          await finish(id, taker)
          return
        }
      } catch {
        if (error as? DaemonError)?.isGone == true, let remote = meeting.remote {
          // The owner has deleted it.
          await drop(id, remote)
          return
        }
        fails += 1
      }
      try? await clock.sleep(
        for: fails == 0 ? Self.step : Self.pauses[min(fails, Self.pauses.count) - 1])
    }
  }

  private func begin(_ meeting: TakenMeeting, at client: Client, _ taker: MeetingTaker) async throws
  {
    let record: MeetingRecord
    // One of an earlier version may wait here with a longer title.
    let title = Self.short(meeting.title)
    do {
      record = try await client.beginMeeting(
        as: meeting.id, in: meeting.threadId, title: title,
        sound: meeting.sources.contains(.mac) ? .both : .microphone,
        at: meeting.startedAt)
    } catch let error as DaemonError where error.isRefusal && meeting.threadId != nil {
      // The talk was put away meanwhile. What was heard must not be lost for that, so it gets a talk of its own.
      record = try await client.beginMeeting(
        as: UUID(from: meeting.id), in: nil, title: title,
        sound: meeting.sources.contains(.mac) ? .both : .microphone,
        at: meeting.startedAt)
    }
    await taker.note(meeting.id) { ($0.remote, $0.threadId) = (record.id, record.threadId) }
  }

  private func finish(_ id: UUID, _ taker: MeetingTaker) async {
    guard let meeting = await taker.note(id, { $0.isSent = true }), meeting.keepsSound,
      let remote = meeting.remote
    else {
      spool?.remove(id)
      return
    }
    kept[remote] = meeting
  }

  /// Whether nothing of it is on this Mac any more.
  @discardableResult
  private func drop(_ id: UUID, _ remote: MeetingId) async -> Bool {
    let isGone = await taker?.forget(id) ?? false
    kept[remote] = nil
    if now?.meeting.id == id { show(nil) }
    return isGone
  }

  /// Everything that was deleted for good and could not go from here at once.
  private func forgetRest() async {
    guard !options.toForget.isEmpty, (try? take()) != nil, let spool else { return }
    for id in options.toForget {
      var isGone = true
      for meeting in spool.all() where meeting.remote == id {
        if await !drop(meeting.id, id) { isGone = false }
      }
      if isGone { options.toForget.remove(id) }
    }
  }

  // MARK: The sound that was kept

  /// One file for every player, made in memory: nothing of it lies open on the disk before the owner says where it goes.
  public func soundFile(of id: MeetingId) async throws -> Data {
    guard let meeting = kept[id], let spool else { throw No.failed }
    return try await Self.whole(meeting, from: spool)
  }

  @concurrent nonisolated private static func whole(
    _ meeting: TakenMeeting, from spool: MeetingSpool
  ) async throws -> Data {
    var data = Data()
    try spool.sound(of: meeting) { data.append($0) }
    return data
  }

  public func dropSound(of id: MeetingId) {
    guard let meeting = kept.removeValue(forKey: id) else { return }
    if spool?.remove(meeting.id) == false { kept[id] = meeting }
  }
}

extension MeetingDesk: OwnerMeetings {
  /// A bot was asked to take notes or to stop, or the owner ends it on another device.
  public func answer(_ asked: MeetingAsked) async -> MeetingSaid {
    func said(_ id: MeetingId?, _ reason: MeetingSaid.Reason? = nil) -> MeetingSaid {
      MeetingSaid(askId: asked.askId, meetingId: id, reason: reason)
    }
    if asked.what == .stop, let id = asked.meetingId {
      // This one and no other: the word can be late, and the next meeting may have begun since.
      guard let meeting = spool?.all().first(where: { $0.remote == id }) else {
        return said(nil, MeetingSaid.Reason.none)
      }
      await taker?.end(meeting.id)
      return said(id)
    }
    guard asked.what != .stop else {
      guard let meeting = now?.meeting else { return said(nil, MeetingSaid.Reason.none) }
      await end()
      return said(meeting.remote)
    }
    guard asked.what == .start, let thread = asked.threadId else { return said(nil, .failed) }
    do {
      try await begin(in: thread, title: asked.title ?? "", sound: asked.sound)
    } catch {
      let reason: MeetingSaid.Reason =
        switch error {
        case .waiting: .waiting
        case .refused: .refused
        case .busy: .busy
        case .unsupported: .unsupported
        case .noRoom, .failed: .failed
        }
      return said(nil, reason)
    }
    let id = now?.meeting.id
    let end = ContinuousClock.now + Self.forTheBots
    while let now, now.meeting.id == id, now.meeting.remote == nil, ContinuousClock.now < end {
      try? await clock.sleep(for: .milliseconds(100))
    }
    return said(now?.meeting.remote)
  }

  /// It is noted before anything else. What cannot go now, as behind the lock or after a crash, goes with the next start.
  public func forget(_ meetings: [MeetingId]) async {
    guard !meetings.isEmpty else { return }
    options.toForget.formUnion(meetings)
    await forgetRest()
  }
}

extension MeetingLine {
  init(_ line: HeardLine) {
    self.init(n: line.n, at: line.at, who: line.who == .mac ? .mac : .room, text: line.text)
  }
}

extension UUID {
  /// Another one, always the same for the same.
  fileprivate init(from other: UUID) {
    var bytes = other.uuid
    bytes.15 ^= 0xff
    self.init(uuid: bytes)
  }
}
