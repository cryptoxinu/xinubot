import UserNotifications
import XinuPlatform

/// Notices on this Mac while the app runs. Lane L35a asks for the permission.
struct MacNotifier: Notifier {
  private var center: UNUserNotificationCenter { .current() }

  /// Push goes to the iPhone.
  func register() async throws -> PushRegistration? { nil }

  func show(_ notice: Notice) async {
    let content = UNMutableNotificationContent()
    content.title = notice.title
    content.body = notice.body
    if notice.urgent { content.interruptionLevel = .timeSensitive }
    try? await center.add(
      UNNotificationRequest(identifier: notice.id, content: content, trigger: nil))
  }

  func withdraw(_ ids: [String]) async {
    center.removeDeliveredNotifications(withIdentifiers: ids)
    center.removePendingNotificationRequests(withIdentifiers: ids)
  }

  func delivered() async -> [String] {
    await center.deliveredNotifications().map(\.request.identifier)
  }

  func setBadge(_ count: Int) async { try? await center.setBadgeCount(count) }
}
