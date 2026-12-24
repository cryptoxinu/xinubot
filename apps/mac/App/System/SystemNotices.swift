import HelperCore
import UserNotifications

/// Notices of the system. Without the owner's permission they are not shown, and nothing asks for it here.
struct SystemNotices: Notifying {
  func show(title: String, text: String) async -> Bool {
    let center = UNUserNotificationCenter.current()
    guard await center.notificationSettings().authorizationStatus == .authorized else {
      return false
    }
    let content = UNMutableNotificationContent()
    content.title = title
    content.body = text
    let request = UNNotificationRequest(
      identifier: UUID().uuidString, content: content, trigger: nil)
    return (try? await center.add(request)) != nil
  }

  /// After the owner's click only.
  static func ask() async -> Bool {
    (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]))
      ?? false
  }
}
