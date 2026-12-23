import UserNotifications
import XinuPlatform

/// Notices on this phone. Lane L09b adds the registration for push and asks for the permission.
struct PhoneNotifier: Notifier {
  private var center: UNUserNotificationCenter { .current() }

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
