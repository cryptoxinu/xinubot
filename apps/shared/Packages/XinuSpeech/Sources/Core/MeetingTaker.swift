import Foundation
import Synchronization

/// How far the taking of a meeting is, for the sign that is there as long as it goes on.
public struct MeetingNow: Sendable, Equatable {
  public enum Trouble: Sendable, Equatable {
    /// The microphone is gone, and it is tried again and again.
    case deaf
    /// The model is not on this Mac yet. What is said is kept as sound until then.
    case noModel
    /// Nothing can be written to the disk. All of it is held in memory until that goes again.
    case noRoom
    /// The room is heard, and what the Mac plays is not, though the owner wanted both. It is tried again and again.
    case noMacSound
  }
  public var meeting: TakenMeeting
  /// The microphone is on.
  public var isListening: Bool
  public var trouble: Trouble?
  public var needsResume: Bool

  public init(
    meeting: TakenMeeting, isListening: Bool, trouble: Trouble? = nil, needsResume: Bool = false
  ) {
    self.meeting = meeting
    self.isListening = isListening
    self.trouble = trouble
    self.needsResume = needsResume
  }
}

/// Takes a meeting on this Mac. Every sound goes into the spool first, and what is written down is read from there alone.
/// So a model that comes late, a lid that is closed and an app that crashed all go the same way, and nothing is lost.
public actor MeetingTaker {
  /// Nobody has said anything for so long: the meeting is over. The same holds for one that was broken off.
  public static let quiet: TimeInterval = 30 * 60
  private static let pauses: [Duration] = [.seconds(2), .seconds(10), .seconds(30)]
  /// Stands in the transcript where sound is there that cannot be read, so that nobody takes it for silence.
  static let gap = "(Two seconds of the sound could not be read.)"

  private let spool: MeetingSpool
  private let source: any MeetingSource
  private let writer: any MeetingWriter
  private let clock: any Clock<Duration>
  private let now: @Sendable () -> Date
  private let tell: @Sendable (MeetingNow) -> Void

  /// Those that are not written down to the end, by id. At most one of them listens.
  private var open: [UUID: TakenMeeting] = [:]
  private var writing: [UUID: Task<Void, Never>] = [:]
  private var bells: [UUID: Bell] = [:]
  /// `hears`: sound comes in. Otherwise the microphone is gone and is tried again.
  private var listening: (id: UUID, task: Task<Void, Never>, hears: Bool)?
  /// The microphone goes off, and what it gave before is still taken.
  private var quieting: (id: UUID, task: Task<Void, Never>)?
  private var packers: [HeardBy: SoundPacker] = [:]
  private var trouble: MeetingNow.Trouble?
  /// What should be heard and is not.
  private var missing: Set<HeardBy> = []
  /// Until the disk has all of it.
  private var storing: Task<Void, Never>?
  private var paused: UUID?
  private var isAsleep = false

  public init(
    spool: MeetingSpool, source: any MeetingSource, writer: any MeetingWriter,
    clock: any Clock<Duration> = ContinuousClock(),
    now: @escaping @Sendable () -> Date = { Date() },
    tell: @escaping @Sendable (MeetingNow) -> Void
  ) {
    self.spool = spool
    self.source = source
    self.writer = writer
    self.clock = clock
    self.now = now
    self.tell = tell
  }

  /// The one that is being taken, also while this Mac sleeps.
  public var current: TakenMeeting? { open.values.first { $0.endedAt == nil } }

  // MARK: Beginning and end

  public enum Problem: Error {
    /// The disk takes nothing.
    case noRoom
    case unread
  }

  /// Throws when the sound does not start or the disk takes nothing, and then there is no meeting.
  public func begin(_ meeting: TakenMeeting) async throws {
    guard spool.save(meeting), (try? spool.reserveEnd(meeting.id)) != nil else {
      spool.remove(meeting.id)
      throw Problem.noRoom
    }
    open[meeting.id] = meeting
    do { try await listen(to: meeting) } catch {
      open[meeting.id] = nil
      spool.remove(meeting.id)
      throw error
    }
    write(meeting.id)
    say(meeting.id)
  }

  /// The microphone goes off before anything else. What is not written down yet goes on by itself. `only`: this one, and
  /// not another that has begun since.
  public func end(_ only: UUID? = nil, at time: Date? = nil) async {
    guard let id = current?.id, only == nil || only == id else { return }
    spool.markEnd(id)
    await silence()
    if paused == id { paused = nil }
    change(id) { $0.endedAt = time ?? now() }
    bells[id]?.ring()
  }

  /// A relaunch cannot tell whether End was interrupted. Transcribe what was saved, but wait for a tap to record.
  public func resume() async {
    for meeting in spool.all() where open[meeting.id] == nil && !meeting.isWritten {
      open[meeting.id] = meeting
      // A piece may have come to the disk after the last word about it.
      let last = meeting.sources.compactMap { who in
        spool.pieces(of: who, in: meeting.id).last.flatMap {
          spool.piece(at: $0, of: who, in: meeting.id)?.ends
        }
      }.max()
      let until = max(meeting.heardUntil, last ?? 0)
      let heardAt = meeting.startedAt.addingTimeInterval(TimeInterval(until) / 1000)
      let ended = spool.hasEnded(meeting.id) || now().timeIntervalSince(heardAt) >= Self.quiet
      if meeting.endedAt == nil && !ended { paused = meeting.id }
      change(meeting.id) {
        $0.heardUntil = until
        if $0.endedAt == nil && ended { $0.endedAt = heardAt }
      }
      say(meeting.id)
      write(meeting.id)
    }
  }

  public func resumeRecording(_ id: UUID) async {
    guard paused == id, current?.id == id, !isAsleep else { return }
    do { try spool.reserveEnd(id) } catch {
      trouble = .noRoom
      return say(id)
    }
    paused = nil
    await goOn()
  }

  /// The Mac goes to sleep. What was heard is on the disk when this returns.
  public func sleep() async {
    guard let id = current?.id else { return }
    isAsleep = true
    await silence()
    _ = spool.again()
    say(id)
  }
  public func wake() async {
    guard isAsleep else { return }
    isAsleep = false
    await goOn()
  }

  private func goOn() async {
    await quieting?.task.value
    guard let meeting = current, paused != meeting.id, listening == nil, !isAsleep else { return }
    let last = meeting.startedAt.addingTimeInterval(TimeInterval(meeting.heardUntil) / 1000)
    guard now().timeIntervalSince(last) < Self.quiet else { return await end(at: last) }
    do { try await listen(to: meeting) } catch {
      trouble = .deaf
      listening = (meeting.id, Task { await self.tryAgain(meeting.id) }, false)
    }
    say(meeting.id)
  }

  /// The owner has deleted it. Whether nothing of it is here any more.
  @discardableResult
  public func forget(_ id: UUID) async -> Bool {
    if listening?.id == id || quieting?.id == id { await silence() }
    if paused == id { paused = nil }
    open[id] = nil
    writing.removeValue(forKey: id)?.cancel()
    bells.removeValue(forKey: id)?.ring()
    return spool.remove(id)
  }

  /// What the daemon has said of it. Only the lines that it has are taken out.
  @discardableResult
  public func note(_ id: UUID, _ edit: @Sendable (inout TakenMeeting) -> Void) -> TakenMeeting? {
    if open[id] != nil {
      change(id, edit)
      return open[id]
    }
    guard var meeting = spool.all().first(where: { $0.id == id }) else { return nil }
    edit(&meeting)
    if !spool.save(meeting) { storeAgain() }
    return meeting
  }

  // MARK: Listening

  private func listen(to meeting: TakenMeeting) async throws {
    missing = []
    let sounds = try await source.start(meeting.sources) { [weak self] missing in
      Task { [weak self] in await self?.misses(missing, in: meeting.id) }
    }
    // Whoever ended it meanwhile has the last word.
    guard open[meeting.id]?.endedAt == nil, open[meeting.id] != nil, !isAsleep, quieting == nil
    else {
      return await source.stop()
    }
    trouble = nil
    packers = Dictionary(
      uniqueKeysWithValues: meeting.sources.map {
        ($0, SoundPacker(who: $0, began: meeting.startedAt))
      })
    let id = meeting.id
    listening = (
      id,
      Task {
        for await chunk in sounds { self.take(chunk, of: id) }
        self.flush(id)
        await self.brokeOff(id)
      }, true
    )
  }

  private func misses(_ sources: Set<HeardBy>, in id: UUID) {
    guard current?.id == id, missing != sources else { return }
    missing = sources
    say(id)
  }

  private func take(_ chunk: SoundChunk, of id: UUID) {
    guard listening?.id == id || quieting?.id == id, let pieces = packers[chunk.who]?.take(chunk)
    else { return }
    keep(pieces, of: id)
    guard quieting == nil, let meeting = open[id] else { return }
    // As long as something waits to be written down, nobody knows how quiet it was.
    let heard = Int(chunk.ended.timeIntervalSince(meeting.startedAt) * 1000)
    let isBehind = meeting.sources.contains {
      (spool.pieces(of: $0, in: id).last ?? 0) > meeting.through[$0.rawValue, default: 0] + 120_000
    }
    if !pieces.isEmpty, !isBehind, heard - meeting.lastWords > Int(Self.quiet * 1000) {
      let last = meeting.startedAt.addingTimeInterval(TimeInterval(meeting.lastWords) / 1000)
      Task { await self.end(id, at: last) }
    }
  }

  private func keep(_ pieces: [SoundPiece], of id: UUID) {
    guard let last = pieces.map(\.ends).max() else { return }
    let isKept = pieces.map { spool.keep($0, of: id) }.allSatisfy(\.self)
    change(id) { $0.heardUntil = max($0.heardUntil, last) }
    if !isKept { storeAgain() }
    bells[id]?.ring()
  }

  /// The disk has not taken something. It is held in memory, said, and tried until it lies there.
  private func storeAgain() {
    if trouble != .deaf { trouble = .noRoom }
    if let id = current?.id { say(id) }
    guard storing == nil else { return }
    storing = Task {
      for tries in 0... {
        let pause = Self.pauses[min(tries, Self.pauses.count - 1)]
        do { try await clock.sleep(for: pause) } catch { break }
        if spool.again() { break }
      }
      storing = nil
      if trouble == .noRoom { trouble = nil }
      for id in open.keys {
        dropWritten(id)
        say(id)
      }
    }
  }

  private func flush(_ id: UUID) {
    for who in HeardBy.allCases {
      if let rest = packers[who]?.rest() { keep(rest, of: id) }
    }
    packers = [:]
  }

  /// The microphone is off when this returns, and all that it gave is on the disk, also what nobody had taken yet.
  private func silence() async {
    if let quieting { return await quieting.task.value }
    guard let (id, task, hears) = listening else { return }
    listening = nil
    let work = Task {
      if !hears { task.cancel() }
      // Its stream ends with that, and so does the task that reads it.
      await source.stop()
      await task.value
      flush(id)
      quieting = nil
    }
    quieting = (id, work)
    await work.value
  }

  /// Other headphones, or a microphone that was pulled out.
  private func brokeOff(_ id: UUID) async {
    guard listening?.id == id else { return }
    await source.stop()
    guard listening?.id == id else { return }
    trouble = .deaf
    listening = (id, Task { await self.tryAgain(id) }, false)
    say(id)
  }

  private func tryAgain(_ id: UUID) async {
    for tries in 0... {
      do { try await clock.sleep(for: Self.pauses[min(tries, Self.pauses.count - 1)]) } catch {
        return
      }
      guard listening?.id == id, let meeting = open[id], meeting.endedAt == nil else { return }
      if (try? await listen(to: meeting)) != nil { return say(id) }
    }
  }

  // MARK: Writing down

  private func write(_ id: UUID) {
    guard let meeting = open[id], writing[id] == nil else { return }
    let bell = Bell()
    bells[id] = bell
    writing[id] = Task {
      await withTaskGroup { group in
        for who in meeting.sources { group.addTask { await self.write(who, of: id, bell) } }
        if meeting.sources.count > 1 { group.addTask { await self.settle(id) } }
      }
      self.finish(id)
    }
  }

  private func write(_ who: HeardBy, of id: UUID, _ bell: Bell) async {
    var fails = 0
    while !Task.isCancelled, let locale = open[id]?.locale {
      do {
        try await writer.makeReady(for: locale)
        if trouble == .noModel {
          trouble = nil
          say(id)
        }
        let from = Reading(at: open[id]?.through[who.rawValue] ?? 0)
        let sounds = AsyncStream(unfolding: { await self.next(who, of: id, from, bell) })
        for try await words in writer.write(sounds, of: who, in: locale) {
          take(words, of: id)
          fails = 0
        }
        try Task.checkCancellation()
        // It is over only when the stream has had the last piece.
        if from.isOver { return }
        if let at = from.unread, let meeting = open[id] {
          // The words before it are certain now, so nothing else waits for it.
          guard fails >= Self.pauses.count else { throw Problem.unread }
          let start = max(at, meeting.through[who.rawValue] ?? 0)
          take(
            HeardWords(who: who, at: start, until: at + SoundPacker.length, text: Self.gap),
            of: id)
          fails = 0
          continue
        }
      } catch is CancellationError { return } catch {
        if await writer.availability(for: locale) != .ready, trouble == nil {
          trouble = .noModel
          say(id)
        }
      }
      try? await clock.sleep(for: Self.pauses[min(fails, Self.pauses.count - 1)])
      fails += 1
    }
  }

  /// Where one reading of the spool is.
  private final class Reading: Sendable {
    private struct State {
      var at: Int
      var isOver = false
      var unread: Int?
    }
    private let state: Mutex<State>
    init(at: Int) { state = Mutex(State(at: at)) }
    var at: Int {
      get { state.withLock { $0.at } }
      set { state.withLock { $0.at = newValue } }
    }
    var isOver: Bool {
      get { state.withLock { $0.isOver } }
      set { state.withLock { $0.isOver = newValue } }
    }
    /// A piece that is there and could not be read. The stream ends before it.
    var unread: Int? {
      get { state.withLock { $0.unread } }
      set { state.withLock { $0.unread = newValue } }
    }
  }

  /// The next piece that is not written down yet. It waits for one as long as the meeting goes on.
  private func next(_ who: HeardBy, of id: UUID, _ from: Reading, _ bell: Bell) async
    -> SoundPiece?
  {
    while !Task.isCancelled, let meeting = open[id] {
      let rung = bell.count
      for at in spool.pieces(of: who, in: id) where at + SoundPacker.length > from.at {
        guard let whole = spool.piece(at: at, of: who, in: id) else {
          from.unread = at
          return nil
        }
        guard let piece = whole.after(from.at) else { continue }
        from.at = piece.ends
        return piece
      }
      if meeting.endedAt != nil {
        from.isOver = true
        return nil
      }
      await bell.next(after: rung)
    }
    return nil
  }

  private func take(_ words: HeardWords, of id: UUID) {
    guard let meeting = open[id] else { return }
    change(id) {
      $0.through[words.who.rawValue] = max($0.through[words.who.rawValue] ?? 0, words.until)
      let text = words.text.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !text.isEmpty else { return }
      $0.lastWords = max($0.lastWords, words.until)
      $0.waiting.append(
        HeardWords(who: words.who, at: words.at, until: words.until, text: text))
      if meeting.sources.count == 1 { Self.settle(&$0, now: nil) }
    }
    dropWritten(id)
  }
  /// Its words are certain, so the sound can go.
  private func dropWritten(_ id: UUID) {
    guard let meeting = open[id], !meeting.keepsSound else { return }
    for who in meeting.sources {
      spool.drop(who, before: meeting.through[who.rawValue] ?? 0, of: id)
    }
  }

  /// Now and then the words of both sources are put into one order.
  private func settle(_ id: UUID) async {
    while !Task.isCancelled, let meeting = open[id], meeting.endedAt == nil {
      try? await clock.sleep(for: .milliseconds(HeardOrder.waits / 2))
      guard open[id]?.waiting.isEmpty == false else { continue }
      let time = Int(now().timeIntervalSince(meeting.startedAt) * 1000)
      change(id) { Self.settle(&$0, now: time) }
    }
  }
  private static func settle(_ meeting: inout TakenMeeting, now: Int?) {
    let order = HeardOrder(isBoth: meeting.sources.count > 1)
    meeting.add(order.settled(&meeting.waiting, now: now))
  }

  private func finish(_ id: UUID) {
    guard !Task.isCancelled, let meeting = open[id], meeting.endedAt != nil else { return }
    change(id) {
      Self.settle(&$0, now: nil)
      $0.isWritten = true
    }
    if !meeting.keepsSound {
      for who in HeardBy.allCases { spool.drop(who, before: .max / 2, of: id) }
    }
    (open[id], writing[id], bells[id]) = (nil, nil, nil)
  }

  // MARK: What is known

  private func change(_ id: UUID, _ edit: (inout TakenMeeting) -> Void) {
    guard var meeting = open[id] else { return }
    edit(&meeting)
    guard meeting != open[id] else { return }
    open[id] = meeting
    if !spool.save(meeting) { storeAgain() }
    say(id)
  }

  private func say(_ id: UUID) {
    guard let meeting = open[id] else { return }
    let isCurrent = meeting.endedAt == nil
    let trouble = trouble ?? (missing.contains(.mac) ? .noMacSound : nil)
    tell(
      MeetingNow(
        meeting: meeting, isListening: isCurrent && listening?.id == id && trouble != .deaf,
        trouble: isCurrent || trouble == .noModel || trouble == .noRoom ? trouble : nil,
        needsResume: paused == id))
  }
}

/// Wakes those who wait for something new. Whoever looks at the count first misses no ring.
final class Bell: Sendable {
  private struct State {
    var count = 0
    var waiting: [UUID: CheckedContinuation<Void, Never>] = [:]
  }
  private let state = Mutex(State())

  var count: Int { state.withLock { $0.count } }

  func ring() {
    let waiting = state.withLock { state in
      state.count += 1
      defer { state.waiting = [:] }
      return Array(state.waiting.values)
    }
    for one in waiting { one.resume() }
  }

  func next(after count: Int) async {
    let id = UUID()
    await withTaskCancellationHandler {
      await withCheckedContinuation { waits in
        let isNew = state.withLock { state in
          guard state.count == count, !Task.isCancelled else { return true }
          state.waiting[id] = waits
          return false
        }
        if isNew { waits.resume() }
      }
    } onCancel: {
      state.withLock { $0.waiting.removeValue(forKey: id) }?.resume()
    }
  }
}
