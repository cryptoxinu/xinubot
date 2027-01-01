import Foundation
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuStore

/// The way to the Mac past the store. An iPhone that is locked cannot open what it keeps, and most answers on a notice and
/// most words from a Watch come while it is. The key of this device still signs then, so they go to the Mac directly; what
/// the Mac does not take now waits on the shelf until the store can be opened.
extension Client {
  /// By which way words of the owner came that were not written in the app. The names are those of `RequestWay`.
  public enum OutsideWay: String, Sendable { case watch, notice }

  /// Words from a Watch or notice never carry the session of the iPhone, even when its app is open (R-715).
  func marked(_ mutation: Mutation, by way: OutsideWay) -> Mutation {
    guard mutation.kind == .message else { return mutation }
    let source: RequestWay = way == .watch ? .watch : .notice
    var body = mutation.body
    body["way"] = .string(source.rawValue)
    body["session"] = nil
    return Mutation(
      kind: mutation.kind, route: mutation.route, body: body,
      expiresAt: mutation.expiresAt, threadId: mutation.threadId, cardId: mutation.cardId)
  }

  static let passLimit: Duration = .seconds(15)

  /// Returns false when it waits on the shelf. Throws when it could neither be sent nor kept.
  func pass(
    _ mutation: Mutation, _ id: UUID, at time: Date, _ isKept: @escaping @MainActor () -> Void
  ) async throws -> Bool {
    guard let identity = try identities.identity(), identity.isBound, let shelf = platform.shelf
    else { throw KeyVaultError.noKeys }
    // First on the disk, then on its way: the system can end the app at any moment.
    let name = id.uuidString.lowercased()
    let words = try JSONEncoder().encode(
      Shelved(daemonPub: identity.daemonPub, at: time.millis, mutation: mutation))
    // A full disk is no reason not to send it.
    let isShelved = (try? shelf.put(words, as: name)) != nil
    if isShelved { isKept() }
    let (method, path) = SyncEngine.split(mutation.route)
    var body = mutation.body
    body["clientOpId"] = .string(name)
    do {
      _ = try await pastTheStore { [body] daemon in
        try await daemon.send(
          method, path, daemon.bytes(body, for: method, path), mutation: true)
      }
    } catch {
      // Also what the Mac refused. The outbox hears the reason once more, and there the owner can read it.
      guard isShelved else { throw error }
      return false
    }
    try? shelf.remove(name)
    return true
  }

  /// Something that was said while the store was closed.
  private struct Shelved: Codable {
    /// Words for one Mac never go to another.
    let daemonPub: String
    let at: Millis
    let mutation: Mutation
  }

  /// The store is open, so what waited goes into the outbox, in the order in which it was said. The Mac may have some of it
  /// already; it knows each by its id and does nothing twice.
  func takeFromShelf(into store: Store, of identity: Identity) async {
    guard let shelf = platform.shelf, let all = try? shelf.read(), !all.isEmpty else { return }
    let waiting = all.compactMap { name, data in
      (try? JSONDecoder().decode(Shelved.self, from: data)).map { (name, $0) }
    }
    for name in Set(all.keys).subtracting(waiting.map(\.0)) { try? shelf.remove(name) }
    for (name, one) in waiting.sorted(by: { $0.1.at < $1.1.at }) {
      if one.daemonPub == identity.daemonPub, let id = UUID(uuidString: name) {
        guard let isKnown = try? await store.knows(op: id) else { return }
        if !isKnown {
          do { try await store.enqueue(one.mutation, id: id, at: one.at) } catch { return }
        }
      }
      try? shelf.remove(name)
    }
  }

  /// Asks the Mac something over a way of its own, which ends with the answer. The Mac proves itself first. Unlike `direct`
  /// it waits for its turn at the store, and ends by itself: the system gives a notice or a Watch little time.
  private func pastTheStore<Answer: Sendable>(
    _ work: @escaping @Sendable (Daemon) async throws -> Answer
  ) async throws -> Answer {
    var answer: Answer?
    try await alone {
      guard let identity = try self.identities.identity(), identity.isBound else {
        throw KeyVaultError.noKeys
      }
      let signer = try self.platform.keys.signers(identity.keys).device
      // Never two ways to the host at once.
      self.stopListening()
      defer { self.listen() }
      let way = self.way(of: identity)
      defer { way.close() }
      let daemon = Daemon(
        transport: way, signer: signer, deviceId: identity.deviceId, daemonPub: identity.daemonPub,
        epoch: identity.epoch, now: self.now)
      let asking = Task {
        var daemon = daemon
        daemon.spoken.max = try await daemon.hello()
        return try await work(daemon)
      }
      let timer = Task { [clock = self.clock] in
        if (try? await clock.sleep(for: Self.passLimit)) != nil { asking.cancel() }
      }
      defer { timer.cancel() }
      answer = try await asking.value
    }
    guard let answer else { throw CancellationError() }
    return answer
  }

  // MARK: From a Watch

  /// There is a Mac that this device belongs to.
  public var hasMac: Bool {
    switch phase {
    case .unpaired, .removing, .notRemoved: false
    default: (try? identities.identity())?.isBound == true
    }
  }

  /// See `Workspace.glances()`. It asks nobody, so it is as old as the last look. It throws while the phone is locked.
  public func glances() async throws -> [(bot: BotRecord, talk: Glance?)] {
    try await borrow(connects: false) { workspace, _ in
      try await workspace.glances()
    }
  }

  /// The end of a talk as the Mac has it now. It needs nothing that is kept here.
  public func glance(at thread: ThreadId) async throws -> Glance {
    guard Self.isId(thread) else { throw DaemonError.unreadable }
    let path = "/threads/\(thread)/events?limit=\(Glance.events)"
    let data: Data
    if present != nil {
      data = try await borrow { workspace, isWanted in
        guard await workspace.isLive(within: Workspace.askReach, while: isWanted) else {
          throw TransportError.hostSilent
        }
        return try await workspace.read(path)
      }
    } else {
      data = try await pastTheStore { try await $0.send("GET", path) }
    }
    return Glance(try JSONDecoder().decode(RawPage.self, from: data).read(), of: thread)
  }

  private static func isId(_ text: String) -> Bool {
    !text.isEmpty && text.count <= 64
      && text.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_") }
  }

  /// What came of words that the owner said on the Watch.
  public enum Said: Sendable, Equatable {
    case sent(in: ThreadId)
    /// They are on this device and go by themselves.
    case kept(in: ThreadId)
    /// There is no talk with this bot, and none could be begun now.
    case noTalk
    /// This device could neither send nor keep them.
    case notKept
    /// The Mac did not take them. They are on this device, with the reason.
    case notTaken
    case tooLong
    case unpaired
  }

  /// `thread`: nil where the Watch knows of no talk with this bot yet. `id`: the same words twice are one message.
  public func say(
    _ words: String, to bot: Slug, in thread: ThreadId?, as id: UUID, by way: OutsideWay
  ) async -> Said {
    guard let identity = try? identities.identity(), identity.isBound else { return .unpaired }
    guard words.utf8.count < Workspace.largestMessage / 2 else { return .tooLong }
    guard let thread = await talk(with: bot, thread) else { return .noTalk }
    switch try? await outcome(of: Self.message(words, in: thread), id: id, by: way) {
    case .arrived: return .sent(in: thread)
    case .waits: return .kept(in: thread)
    case .refused: return .notTaken
    case nil: return .notKept
    }
  }

  private func talk(with bot: Slug, _ named: ThreadId?) async -> ThreadId? {
    if let named { return Self.isId(named) ? named : nil }
    return try? await borrow { workspace, isWanted in
      guard let bot = try await workspace.activeBots().first(where: { $0.slug == bot }) else {
        return nil
      }
      return try await workspace.talk(with: bot, within: Workspace.askReach, while: isWanted)
    }
  }

  nonisolated public static func message(_ words: String, in thread: ThreadId) -> Mutation {
    let block: JSONObject = [
      "type": .string("text"), "text": .string(words), "inputKind": .string("typed"),
    ]
    let body: JSONObject = ["blocks": .array([.object(block)])]
    return Mutation(
      kind: .message, route: "POST /threads/\(thread)/messages", body: body,
      threadId: thread)
  }
}
