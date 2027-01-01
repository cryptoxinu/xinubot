import WatchConnectivity
import XinuWrist

/// The link of the system to the owner's Watch. It is there only in a build that has the app for the Watch, and says
/// nothing while no Watch is paired or that app is not on it.
@MainActor
final class WatchLine: NSObject {
  /// What the Watch asks, while it waits for the answer.
  var answers: @MainActor (WristAsk) async -> WristAnswer = { _ in .cannot(.notPaired) }
  /// Words that it left while this iPhone was not near.
  var takes: @MainActor (WristSaying) async -> Void = { _ in }
  /// The Watch is there now, or its app is.
  var appeared: @MainActor () -> Void = {}

  private let link = WCSession.default
  private let phone: PhoneSession

  init(on phone: PhoneSession) { self.phone = phone }

  /// Nil without the app for the Watch.
  static func standard(on phone: PhoneSession) -> WatchLine? {
    guard Bundle.main.object(forInfoDictionaryKey: "XinuHasWatch") as? Bool == true,
      WCSession.isSupported()
    else { return nil }
    return WatchLine(on: phone)
  }

  func open() {
    link.delegate = self
    link.activate()
  }

  var hasWatch: Bool {
    link.activationState == .activated && link.isPaired && link.isWatchAppInstalled
  }

  /// The newest one takes the place of what the Watch did not get yet.
  func show(_ book: WristBook) throws {
    try link.updateApplicationContext(WristWire.pack(book))
  }

  /// The system woke the app for this and lets it go on until the work is done.
  private func answer(_ ask: WristAsk?) async -> WristAnswer {
    guard let ask else { return .cannot(.noMac) }
    let rest = phone.stayAwake {}
    defer { rest() }
    return await answers(ask)
  }

  private func take(_ saying: WristSaying) async {
    let rest = phone.stayAwake {}
    defer { rest() }
    await takes(saying)
  }
}

extension WatchLine: WCSessionDelegate {
  nonisolated func session(
    _ session: WCSession, activationDidCompleteWith state: WCSessionActivationState,
    error: (any Error)?
  ) { Task { @MainActor in appeared() } }

  nonisolated func sessionWatchStateDidChange(_ session: WCSession) {
    Task { @MainActor in appeared() }
  }

  nonisolated func sessionDidBecomeInactive(_ session: WCSession) {}

  /// The owner wears another Watch now.
  nonisolated func sessionDidDeactivate(_ session: WCSession) { session.activate() }

  nonisolated func session(
    _ session: WCSession, didReceiveMessage message: [String: Any],
    replyHandler: @escaping ([String: Any]) -> Void
  ) {
    let ask = WristWire.open(WristAsk.self, message)
    nonisolated(unsafe) let reply = replyHandler
    Task { @MainActor in
      let said = await answer(ask)
      reply((try? WristWire.pack(said)) ?? [:])
    }
  }

  nonisolated func session(_ session: WCSession, didReceiveUserInfo fields: [String: Any]) {
    guard let saying = WristWire.open(WristSaying.self, fields) else { return }
    Task { @MainActor in await take(saying) }
  }
}
