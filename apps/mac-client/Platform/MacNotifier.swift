import UserNotifications
import XinuPlatform

/// Notices on this Mac while the app runs. Lane L35a asks for the permission.
final class MacNotifier: NSObject, Notifier, UNUserNotificationCenterDelegate {
  private let answers = NoticeReplies()
  private var center: UNUserNotificationCenter { .current() }

  override init() {
    super.init()
    center.delegate = self
  }

  /// Push goes to the iPhone.
  func register() async throws -> PushRegistration? { nil }

  // The system itself puts a request in the place of one with the same identifier.
  func show(_ notice: Notice) async { try? await add(notice, nil) }

  /// A Mac has no notices for a place.
  func schedule(_ notice: Notice, _ time: NoticeTime) async throws {
    guard case .at(let date) = time else { throw NoticeError.placeNotAllowed }
    let wait = max(date.timeIntervalSinceNow, 1)
    try await add(notice, UNTimeIntervalNotificationTrigger(timeInterval: wait, repeats: false))
  }

  private func add(_ notice: Notice, _ trigger: UNNotificationTrigger?) async throws {
    let content = UNMutableNotificationContent()
    content.title = notice.title
    content.body = notice.body
    content.categoryIdentifier = notice.category ?? ""
    content.interruptionLevel =
      switch notice.level {
      case .passive: .passive
      case .active: .active
      case .timeSensitive: .timeSensitive
      }
    try await center.add(
      UNNotificationRequest(identifier: notice.id, content: content, trigger: trigger))
  }

  func withdraw(_ ids: [String]) async {
    center.removeDeliveredNotifications(withIdentifiers: ids)
    center.removePendingNotificationRequests(withIdentifiers: ids)
  }

  func delivered() async -> [String] {
    await center.deliveredNotifications().map(\.request.identifier)
  }

  func pending() async -> [String] {
    await center.pendingNotificationRequests().map(\.identifier)
  }

  func setBadge(_ count: Int) async { try? await center.setBadgeCount(count) }

  // MARK: Categories and what the owner answers

  func set(categories: [NoticeCategory]) async {
    center.setNotificationCategories(
      Set(
        categories.map {
          UNNotificationCategory(
            identifier: $0.id, actions: $0.actions.map(Self.action), intentIdentifiers: [])
        }))
  }

  private static func action(_ action: NoticeCategory.Action) -> UNNotificationAction {
    let options: UNNotificationActionOptions = action.needsUnlock ? .authenticationRequired : []
    return action.takesText
      ? UNTextInputNotificationAction(identifier: action.id, title: action.title, options: options)
      : UNNotificationAction(identifier: action.id, title: action.title, options: options)
  }

  func replies() -> AsyncStream<NoticeReply> { answers.stream() }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse
  ) async {
    let system = [UNNotificationDefaultActionIdentifier, UNNotificationDismissActionIdentifier]
    guard !system.contains(response.actionIdentifier) else { return }
    let request = response.notification.request
    answers.add(
      NoticeReply(
        notice: request.identifier, category: request.content.categoryIdentifier,
        action: response.actionIdentifier,
        text: (response as? UNTextInputNotificationResponse)?.userText))
  }
}
