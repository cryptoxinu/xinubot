import WatchConnectivity
import XinuWrist

/// The link of the system to the iPhone.
@MainActor
final class WatchLink: NSObject, PhoneLink {
  private struct NotThere: Error {}

  /// A new book of the iPhone.
  var tells: @MainActor (WristBook) -> Void = { _ in }
  var opened: @MainActor () -> Void = {}

  private let session = WCSession.default
  /// Said before the link was open.
  private var early: [WristSaying] = []

  func open() {
    session.delegate = self
    session.activate()
  }

  /// The system starts the app of the iPhone for it when that is not open.
  func ask(_ ask: WristAsk) async throws -> WristAnswer {
    guard session.activationState == .activated, session.isReachable else { throw NotThere() }
    return try await Self.send(ask)
  }

  private nonisolated static func send(_ ask: WristAsk) async throws -> WristAnswer {
    let message = try WristWire.pack(ask)
    return try await withCheckedThrowingContinuation { waiting in
      WCSession.default.sendMessage(
        message,
        replyHandler: { @Sendable reply in
          if let answer = WristWire.open(WristAnswer.self, reply) {
            waiting.resume(returning: answer)
          } else {
            waiting.resume(throwing: NotThere())
          }
        },
        errorHandler: { @Sendable error in waiting.resume(throwing: error) })
    }
  }

  func leave(_ saying: WristSaying) async {
    guard session.activationState == .activated else {
      early.append(saying)
      return
    }
    guard let fields = try? WristWire.pack(saying) else { return }
    session.transferUserInfo(fields)
  }

  private func isOpen(_ last: WristBook?) async {
    if let last { tells(last) }
    let sayings = early
    early = []
    for saying in sayings { await leave(saying) }
    opened()
  }
}

extension WatchLink: WCSessionDelegate {
  nonisolated func session(
    _ session: WCSession, activationDidCompleteWith state: WCSessionActivationState,
    error: (any Error)?
  ) {
    guard state == .activated else { return }
    let last = WristWire.open(WristBook.self, session.receivedApplicationContext)
    Task { @MainActor in await isOpen(last) }
  }

  nonisolated func session(
    _ session: WCSession, didReceiveApplicationContext fields: [String: Any]
  ) {
    guard let book = WristWire.open(WristBook.self, fields) else { return }
    Task { @MainActor in tells(book) }
  }
}
