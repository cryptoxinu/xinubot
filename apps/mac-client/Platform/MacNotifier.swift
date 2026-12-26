import UserNotifications
import XinuPlatform

/// Notices on this Mac while the app runs. It makes all of them itself: a push goes to the iPhone.
final class MacNotifier: NSObject, Notifier, UNUserNotificationCenterDelegate {
  /// A Mac ends no app that takes longer. This only keeps an answer that nobody takes from waiting for good.
  private static let answerLimit: Duration = .seconds(25)
  private let notices = LocalNotices()

  override init() {
    super.init()
    UNUserNotificationCenter.current().delegate = self
  }

  func register() async throws -> PushRegistration? { nil }

  func permission() async -> NoticePermission { await notices.permission() }
  func askPermission() async -> Bool { await notices.askPermission() }

  func show(_ notice: Notice) async { await notices.show(notice) }

  /// A Mac has no notices for a place.
  func schedule(_ notice: Notice, _ time: NoticeTime) async throws {
    switch time {
    case .at(let date): try await notices.schedule(notice, at: date)
    case .clock(let parts): try await notices.schedule(notice, atClock: parts)
    case .region: throw NoticeError.placeNotAllowed
    }
  }

  func withdraw(_ ids: [String]) async { await notices.withdraw(ids) }
  func delivered() async -> [String] { await notices.delivered() }
  func pending() async -> [String] { await notices.pending() }
  func setBadge(_ count: Int) async { await notices.setBadge(count) }
  func set(categories: [NoticeCategory]) async { await notices.set(categories: categories) }
  func replies() -> AsyncStream<NoticeReply> { notices.replies() }
  func finished(_ reply: NoticeReply) { notices.finished(reply) }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse
  ) async {
    guard let action = LocalNotices.action(named: response.actionIdentifier) else { return }
    let request = response.notification.request
    await notices.carry(
      NoticeReply(
        notice: request.identifier, category: request.content.categoryIdentifier, action: action,
        text: (response as? UNTextInputNotificationResponse)?.userText,
        url: LocalNotices.address(in: request.content), title: request.content.title,
        body: request.content.body),
      atMost: Self.answerLimit)
  }

  /// The app is in front and shows the same thing itself.
  func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification
  ) async -> UNNotificationPresentationOptions { [] }
}
