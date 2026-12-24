import Foundation
import XinuProtocol
import XinuStore

/// What the owner expects to find on the other device: read marks, unsent text and the roster.
public enum StateKey: Hashable, Sendable {
  case read(thread: ThreadId)
  case unsent(thread: ThreadId)
  case roster

  public var wire: OwnerStateKey {
    switch self {
    case .read(let thread): "read:\(thread)"
    case .unsent(let thread): "unsent:\(thread)"
    case .roster: "roster"
    }
  }
}

public struct StateEntry: Sendable, Equatable {
  public let value: JSONValue
  public let rev: Int
}

public protocol OwnerStateStore: Sendable {
  func get(_ key: StateKey) async -> StateEntry?
  func put(_ key: StateKey, _ value: JSONValue) async
}

/// Puts the newest value of each key, and only that. It never touches the outbox.
public actor OwnerState: OwnerStateStore {
  private let store: Store
  private let engine: SyncEngine
  private let clock: any Clock<Duration>
  private let typingPause: Duration
  private var waiting: [StateKey: JSONValue] = [:]
  private var sending: Set<StateKey> = []
  /// Threads whose pause ended while an earlier put was on its way.
  private var late: Set<ThreadId> = []
  private var pauses: [ThreadId: Task<Void, Never>] = [:]
  private var highest: [ThreadId: Int] = [:]
  /// Files of unsent text that the daemon has.
  private var uploaded: Set<Sha256> = []
  private var refusals: [StateKey: Pauses] = [:]
  private var retries: [StateKey: Task<Void, Never>] = [:]
  private var conflicts: AsyncStream<StateKey>.Continuation?

  init(
    store: Store, engine: SyncEngine, clock: any Clock<Duration> = ContinuousClock(),
    typingPause: Duration = .seconds(1)
  ) {
    self.store = store
    self.engine = engine
    self.clock = clock
    self.typingPause = typingPause
  }

  public func get(_ key: StateKey) async -> StateEntry? {
    guard let entry = try? await store.state(key.wire) else { return nil }
    return StateEntry(value: entry.value, rev: entry.rev)
  }

  public func put(_ key: StateKey, _ value: JSONValue) async {
    waiting[key] = value
    await send(key)
  }

  /// Keys whose value another device changed first.
  public var lost: AsyncStream<StateKey> {
    let (stream, continuation) = AsyncStream.makeStream(of: StateKey.self)
    conflicts = continuation
    return stream
  }

  /// After a new connection: whatever could not be put before.
  func resume(_ threads: [ThreadId]) async {
    for key in waiting.keys { await send(key) }
    for thread in threads { await putUnsent(thread) }
  }

  /// A mark that is not further than the last one is not sent.
  public func read(_ thread: ThreadId, upTo seq: Int) async {
    let known: ReadMark? = await get(.read(thread: thread)).flatMap { Lenient.decode($0.value) }
    guard seq > max(known?.seq ?? 0, highest[thread] ?? 0) else { return }
    highest[thread] = seq
    await put(.read(thread: thread), .object(["seq": .integer(Int64(seq))]))
  }

  private func send(_ key: StateKey) async {
    guard !sending.contains(key), await engine.isLive else { return }
    sending.insert(key)
    defer { sending.remove(key) }
    while let value = waiting[key] {
      let rev = await get(key)?.rev ?? 0
      do {
        let answer = try await engine.put(key, value, baseRev: rev)
        refusals[key] = nil
        if waiting[key] == value { waiting[key] = nil }
        try await store.applyState([entry(key, answer)], stateSeq: nil)
      } catch DaemonError.refused(let body) where body.isForNow {
        later(key) { await $0.send(key) }
        return
      } catch DaemonError.refused(let body) {
        // A newer value came in the meantime. It still goes.
        if waiting[key] == value { waiting[key] = nil }
        if body.code == .conflict, let stored = Self.stored(key, body) {
          _ = try? await store.applyState([stored])
          conflicts?.yield(key)
        }
      } catch {
        await engine.reconnect()
        return
      }
    }
  }

  /// One timer for each key. A new one takes the place of the last.
  private func later(
    _ key: StateKey, _ work: @escaping @Sendable (OwnerState) async -> Void
  ) {
    let pause = refusals[key, default: .refused].next()
    retries[key]?.cancel()
    retries[key] = Task { [weak self, clock] in
      guard (try? await clock.sleep(for: pause)) != nil else { return }
      await self?.again(key, work)
    }
  }

  private func again(
    _ key: StateKey, _ work: @Sendable (OwnerState) async -> Void
  ) async {
    // It has rung, so the next one must not end what follows here.
    retries[key] = nil
    await work(self)
  }

  private func entry(_ key: StateKey, _ answer: StatePutAnswer) -> OwnerStateEntry {
    OwnerStateEntry(
      key: key.wire, rev: answer.rev, stateSeq: answer.stateSeq, deviceId: "", at: 0,
      value: answer.value)
  }

  private static func stored(_ key: StateKey, _ body: ErrorBody) -> OwnerStateEntry? {
    guard case .integer(let rev)? = body.details?["rev"], let value = body.details?["value"]
    else { return nil }
    return OwnerStateEntry(
      key: key.wire, rev: Int(rev), stateSeq: 0, deviceId: "", at: 0, value: value)
  }

  // MARK: Unsent text

  /// Kept on this device at once, and put to the daemon a second after typing stops.
  public func type(_ text: UnsentText, in thread: ThreadId) async {
    try? await store.type(text, in: thread)
    pauses[thread]?.cancel()
    pauses[thread] = Task { [clock, typingPause] in
      try? await clock.sleep(for: typingPause)
      if !Task.isCancelled { await putUnsent(thread) }
    }
  }

  /// Puts what the daemon does not have yet. After Send that can be the empty text: a put of the sent one can still be
  /// on its way, or have arrived without an answer.
  func putUnsent(_ thread: ThreadId) async {
    let key = StateKey.unsent(thread: thread)
    guard !sending.contains(key) else {
      late.insert(thread)
      return
    }
    sending.insert(key)
    defer { sending.remove(key) }
    repeat { late.remove(thread) } while await putOnce(key, thread) || late.contains(thread)
  }

  /// Returns true when the same text has to go again, on top of a newer revision.
  private func putOnce(_ key: StateKey, _ thread: ThreadId) async -> Bool {
    guard await engine.isLive, let composer = try? await store.composer(thread), composer.dirty,
      composer.other == nil, Self.fits(composer.text),
      let data = try? JSONEncoder().encode(composer.text),
      let value = try? JSONDecoder().decode(JSONValue.self, from: data)
    else { return false }
    let files = Set(composer.text.attachments.map(\.blob)).subtracting(uploaded)
    do {
      // The daemon takes no text that names a file it does not have.
      try await engine.upload(files.sorted())
      uploaded.formUnion(files)
      let answer = try await engine.put(key, value, baseRev: composer.baseRev)
      refusals[key] = nil
      let isKept = answer.localOnly != true
      try await store.typed(composer.text, took: answer.rev, isKept: isKept, in: thread)
      if isKept { try await store.applyState([entry(key, answer)]) }
    } catch DaemonError.refused(let body) where body.code == .conflict {
      // The refusal does not say who wrote what is stored. It can be a text of this device that was sent since, and
      // that one must not come back into the empty field. The list of changes names the device.
      try? await engine.readState()
      let rev = (try? await store.composer(thread))?.baseRev
      return rev ?? 0 > composer.baseRev
    } catch DaemonError.refused(let body) where body.isForNow {
      later(key) { await $0.putUnsent(thread) }
    } catch DaemonError.refused(let body) where body.code == .notFound && !uploaded.isEmpty {
      // A file can be gone there, as after a restore. It is brought once more.
      let isKnown = composer.text.attachments.contains { !files.contains($0.blob) }
      uploaded = []
      return isKnown
    } catch DaemonError.refused {
      // It stays on this device, and goes again with the next change or the next connection.
    } catch { await engine.reconnect() }
    return false
  }

  /// A text over the limits of a message is not put, and none of its files goes out for it.
  private static func fits(_ text: UnsentText) -> Bool {
    text.text.utf16.count <= maxText && text.attachments.count <= maxFiles
      && text.attachments.allSatisfy { $0.size <= Workspace.largestFile }
  }
  private static let maxText = 100_000
  private static let maxFiles = 100

  /// The owner chose between the two texts.
  public func settle(_ thread: ThreadId, useOther: Bool) async {
    try? await store.choose(useOther: useOther, in: thread)
    await putUnsent(thread)
  }
}

extension ErrorBody {
  /// Nothing is wrong with what was sent. The same goes again later.
  var isForNow: Bool { retryable || tooOld != nil }
}

extension SyncEngine {
  func put(_ key: StateKey, _ value: JSONValue, baseRev: Int) async throws -> StatePutAnswer {
    try await daemon.call(
      "PUT", "/state/\(key.wire)", StatePut(baseRev: baseRev, value: value))
  }
}
