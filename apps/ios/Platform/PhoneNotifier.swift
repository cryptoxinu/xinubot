import CoreLocation
import UIKit
import UserNotifications
import XinuPlatform
import XinuSecurity

/// Notices on this phone: those it sets itself, and those that the daemon sends through Apple.
final class PhoneNotifier: NSObject, Notifier, UNUserNotificationCenterDelegate {
  /// The system ends the app when it says nothing for longer.
  private static let answerLimit: Duration = .seconds(25)
  private static let addressKey = "xinu.url"

  private let answers = NoticeReplies()
  private let reader: PushReader
  private let address = PushAddress {
    Task { @MainActor in UIApplication.shared.registerForRemoteNotifications() }
  }
  private var center: UNUserNotificationCenter { .current() }

  init(reader: PushReader) {
    self.reader = reader
    super.init()
    center.delegate = self
  }

  // MARK: The push service

  func register() async throws -> PushRegistration? {
    guard await permission() == .allowed, let topic = Bundle.main.bundleIdentifier else {
      return nil
    }
    let token = try await address.value()
    return PushRegistration(
      token: token.map { String(format: "%02x", $0) }.joined(),
      environment: BuildPaper.of(.main)?.pushEnvironment ?? "production", topic: topic)
  }

  func registered(_ result: Result<Data, any Error>) { address.came(result) }

  func unregister() async {
    await MainActor.run { UIApplication.shared.unregisterForRemoteNotifications() }
    address.forget()
  }

  func permission() async -> NoticePermission {
    switch await center.notificationSettings().authorizationStatus {
    case .notDetermined: .notAsked
    case .denied: .refused
    default: .allowed
    }
  }

  func askPermission() async -> Bool {
    (try? await center.requestAuthorization(options: [.alert, .badge, .sound])) ?? false
  }

  // The system itself puts a request in the place of one with the same identifier, whether that was pushed, is on the
  // screen or still waits.
  func show(_ notice: Notice) async { try? await add(notice, nil) }

  func schedule(_ notice: Notice, _ time: NoticeTime) async throws {
    switch time {
    case .at(let date):
      let wait = max(date.timeIntervalSinceNow, 1)
      try await add(notice, UNTimeIntervalNotificationTrigger(timeInterval: wait, repeats: false))
    case .clock(let parts):
      try await add(notice, UNCalendarNotificationTrigger(dateMatching: parts, repeats: false))
    case .region(let latitude, let longitude, let radius, let entering):
      // Otherwise the system takes the notice and it never comes.
      guard
        [.authorizedWhenInUse, .authorizedAlways].contains(CLLocationManager().authorizationStatus)
      else { throw NoticeError.placeNotAllowed }
      let region = CLCircularRegion(
        center: CLLocationCoordinate2D(latitude: latitude, longitude: longitude), radius: radius,
        identifier: notice.id)
      region.notifyOnEntry = entering
      region.notifyOnExit = !entering
      try await add(notice, UNLocationNotificationTrigger(region: region, repeats: false))
    }
  }

  private func add(_ notice: Notice, _ trigger: UNNotificationTrigger?) async throws {
    let content = UNMutableNotificationContent()
    content.title = notice.title
    content.body = notice.body
    content.categoryIdentifier = notice.category ?? ""
    if notice.rings { content.sound = .default }
    if let url = notice.url { content.userInfo[Self.addressKey] = url.absoluteString }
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

  func finished(_ reply: NoticeReply) { answers.finish(reply) }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse
  ) async {
    guard response.actionIdentifier != UNNotificationDismissActionIdentifier else { return }
    let request = response.notification.request
    let content = request.content
    // The box is opened again here. What stands beside it in the push is anybody's word.
    let push = try? reader.open(content.userInfo)
    let own =
      request.trigger is UNPushNotificationTrigger
      ? nil : content.userInfo[Self.addressKey] as? String
    let isTap = response.actionIdentifier == UNNotificationDefaultActionIdentifier
    await answers.carry(
      NoticeReply(
        notice: request.identifier, category: content.categoryIdentifier,
        action: isTap ? NoticeReply.open : response.actionIdentifier,
        text: (response as? UNTextInputNotificationResponse)?.userText,
        url: (push?.url ?? own).flatMap(URL.init), actionId: push?.actionId,
        title: content.title, body: content.body),
      atMost: Self.answerLimit)
  }

  /// The app is in front and shows the same thing itself.
  func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification
  ) async -> UNNotificationPresentationOptions { [] }
}
