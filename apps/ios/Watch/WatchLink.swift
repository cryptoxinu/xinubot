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

  /// Before the link is open the system takes nothing. `opened` comes when it is, and then they are offered again.
  func leave(_ saying: WristSaying) async -> Bool {
    guard session.activationState == .activated else {
      session.activate()
      return false
    }
    guard let fields = try? WristWire.pack(saying) else { return false }
    let left = transfers(of: saying.id)
    if left.contains(where: { WristWire.open(WristSaying.self, $0.userInfo) == saying }) {
      return true
    }
    for old in left { old.cancel() }
    session.transferUserInfo(fields)
    return true
  }

  func takeBack(_ id: UUID) async {
    for old in transfers(of: id) { old.cancel() }
  }

  private func transfers(of id: UUID) -> [WCSessionUserInfoTransfer] {
    session.outstandingUserInfoTransfers.filter {
      WristWire.open(WristSaying.self, $0.userInfo)?.id == id
    }
  }

  private func isOpen(_ last: WristBook?) {
    if let last { tells(last) }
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
    Task { @MainActor in isOpen(last) }
  }

  nonisolated func session(
    _ session: WCSession, didReceiveApplicationContext fields: [String: Any]
  ) {
    guard let book = WristWire.open(WristBook.self, fields) else { return }
    Task { @MainActor in tells(book) }
  }
}
