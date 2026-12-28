import Foundation
import XinuProtocol

/// What became of one text that was handed to Messages.
struct TextLeft: Sendable, Equatable {
  /// Its row in the store. Nil: Messages took it without an error, and it was not seen there in time.
  var row: Int?
  var id: String?
  var service: String?
}

/// Hands a text to Messages and looks into the store for it. One at a time, and never a second time.
actor TextSending {
  private let store: TextStore
  private let app: any MessagesApp
  private let clock: any HostClock
  private var last: Task<Void, Never>?

  /// So long the store is watched for it, twice a second.
  static let watch = 25.0
  private static let pause = 0.5

  init(store: TextStore, app: any MessagesApp, clock: any HostClock) {
    (self.store, self.app, self.clock) = (store, app, clock)
  }

  /// Each after the one before, also when that one failed.
  func inTurn<T: Sendable>(_ work: @escaping @Sendable () async throws -> T) async throws -> T {
    let before = last
    let task = Task {
      await before?.value
      return try await work()
    }
    last = Task { _ = try? await task.value }
    return try await task.value
  }

  /// `row`: the newest one before. What is thrown here says that nobody knows, but for a right or a chat that is missing.
  nonisolated func one(_ text: String, chat: String, after row: Int) async throws -> TextLeft {
    do { try await app.send(text, to: chat) } catch {
      switch error {
      case .notAllowed: throw Self.notAllowed
      case .noChat: throw TextStore.noChat
      case .unsure: throw Self.unsure
      }
    }
    var seen: TextStore.Outgoing?
    for _ in 0..<Int(Self.watch / Self.pause) {
      // A store that is busy for a moment is asked again. An error can still go away, when Messages tries another way.
      if let found = try? store.outgoing(after: row, chat: chat, text: text), !found.isEmpty {
        seen = found.first { $0.isSent && !$0.hasError } ?? found[0]
      }
      if let seen, seen.isSent, !seen.hasError {
        return TextLeft(row: seen.row, id: seen.id, service: seen.service.rawValue)
      }
      try await clock.sleep(seconds: Self.pause)
    }
    if seen?.hasError == true { throw Self.unsure }
    return TextLeft()
  }

  static let notAllowed = HelperFailure(
    .permissionMissing, "macOS does not let Xinu Host use Messages",
    details: ["reason": .string("automation")])
  static let unsure = HelperFailure(.toolFailed, "nobody knows whether Messages sent it")
}

/// Whether this Mac can send texts under this version of macOS. Nobody can know that without one that has left, so the owner
/// turns it on with a test text to their own number (R-668).
public final class TextProof: Sendable {
  public enum Problem: Error, Equatable, Sendable {
    case cannotRead, noOwnChat, notAllowed, notSeen

    /// For the window in which the owner has just clicked.
    public var words: String {
      switch self {
      case .cannotRead: "Turn on Full Disk Access for texts first."
      case .noOwnChat:
        "Write a text to your own number or address in Messages on this Mac. Then try again."
      case .notAllowed:
        "macOS does not let Xinu Host use Messages. Allow it under Privacy & Security, Automation."
      case .notSeen:
        "The test text was not seen to leave. Look whether Messages on this Mac can send, then try again."
      }
    }
  }
  static let test = "This is a test. Xinu Bot can send texts from this Mac now."

  private let state: StateBox
  private let store: TextStore
  private let app: any MessagesApp
  private let mac: any MacFacts
  let sending: TextSending

  public init(state: StateBox, store: TextStore, app: any MessagesApp, mac: any MacFacts) {
    (self.state, self.store, self.app, self.mac) = (state, store, app, mac)
    sending = TextSending(store: store, app: app, clock: store.clock)
  }

  public var isSwitchedOn: Bool { state.now.switches.contains(Switches.texting) }
  /// The proof is of one version of macOS, since each can change how Messages takes a text.
  public var isGood: Bool { state.now.textsLeave(on: mac.macosBuild()) }

  /// After a click and a yes of the owner. It sends one text, to nobody but them.
  func prove() async throws {
    guard state.now.switches.contains("apple.messages"), let own = try? store.ownChat() else {
      let isRead = state.now.switches.contains("apple.messages") && (try? store.newestRow()) != nil
      throw isRead ? Problem.noOwnChat : .cannotRead
    }
    guard await app.mayBeTold(asks: true) else { throw Problem.notAllowed }
    let (store, sending) = (store, sending)
    let left = try? await sending.inTurn {
      try await sending.one(Self.test, chat: own, after: store.newestRow())
    }
    guard left?.row != nil else { throw Problem.notSeen }
    let build = mac.macosBuild()
    try state.change { $0.textsProvenOn = build }
  }
}
