import AppKit
import UserNotifications
import XinuPlatform

/// Notices on this Mac while the app runs. It shows all of them itself: a push goes to the iPhone, and a Mac hears of the
/// same over a line of its own.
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
  func show(preparing notice: @Sendable () -> Notice) async {
    await notices.show(preparing: notice)
  }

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
  func own() async -> [OwnNotice] { await notices.own() }
  func setBadge(_ count: Int) async { await notices.setBadge(count) }
  func set(categories: [NoticeCategory]) async { await notices.set(categories: categories) }
  func replies() -> AsyncStream<NoticeReply> { notices.replies() }
  func finished(_ reply: NoticeReply) { notices.finished(reply) }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse
  ) async {
    guard let action = LocalNotices.action(named: response.actionIdentifier) else { return }
    if action == NoticeReply.open { await Self.showWindow() }
    let request = response.notification.request
    await notices.carry(
      NoticeReply(
        notice: request.identifier, category: request.content.categoryIdentifier, action: action,
        text: (response as? UNTextInputNotificationResponse)?.userText,
        url: LocalNotices.address(in: request.content),
        actionId: LocalNotices.actionId(in: request.content), title: request.content.title,
        body: request.content.body, unsent: LocalNotices.unsent(in: request.content)),
      atMost: Self.answerLimit)
  }

  /// Without its window nothing would show what the notice was about. The system asks an app that is opened again for its
  /// window, as after a click in the Dock.
  @MainActor private static func showWindow() {
    guard !NSApplication.shared.windows.contains(where: { $0.isVisible && $0.canBecomeMain })
    else { return }
    NSWorkspace.shared.openApplication(
      at: Bundle.main.bundleURL, configuration: NSWorkspace.OpenConfiguration())
  }

  /// The app is in front and shows the same thing itself, unless it has locked itself or nobody sits before it.
  func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification
  ) async -> UNNotificationPresentationOptions {
    LocalNotices.comesOverApp(notification.request.content) ? [.banner, .list, .sound] : []
  }
}
