import CoreLocation
import UIKit
import UserNotifications
import XinuPlatform
import XinuSecurity

/// Notices on this phone: those it sets itself, and those that the daemon sends through Apple.
final class PhoneNotifier: NSObject, Notifier, UNUserNotificationCenterDelegate {
  /// The system ends the app when it says nothing for longer.
  private static let answerLimit: Duration = .seconds(25)

  private let notices = LocalNotices()
  private let reader: PushReader
  private let address = PushAddress {
    Task { @MainActor in UIApplication.shared.registerForRemoteNotifications() }
  }

  init(reader: PushReader) {
    self.reader = reader
    super.init()
    UNUserNotificationCenter.current().delegate = self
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

  func permission() async -> NoticePermission { await notices.permission() }
  func askPermission() async -> Bool { await notices.askPermission() }

  func show(_ notice: Notice) async { await notices.show(notice) }

  func schedule(_ notice: Notice, _ time: NoticeTime) async throws {
    switch time {
    case .at(let date): try await notices.schedule(notice, at: date)
    case .clock(let parts): try await notices.schedule(notice, atClock: parts)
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
      try await notices.add(
        notice, UNLocationNotificationTrigger(region: region, repeats: false))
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

  /// What the owner said with a button of an alarm goes the same way.
  func answer(_ reply: NoticeReply) async {
    await notices.carry(reply, atMost: Self.answerLimit)
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse
  ) async {
    guard let action = LocalNotices.action(named: response.actionIdentifier) else { return }
    let request = response.notification.request
    let content = request.content
    // The box is opened again here. What stands beside it in the push is anybody's word.
    let push = try? reader.open(content.userInfo)
    let isPush = request.trigger is UNPushNotificationTrigger
    let own = isPush ? nil : LocalNotices.address(in: content)
    await notices.carry(
      NoticeReply(
        notice: request.identifier, category: content.categoryIdentifier, action: action,
        text: (response as? UNTextInputNotificationResponse)?.userText,
        url: (push?.url).flatMap { URL(string: $0) } ?? own, actionId: push?.actionId,
        title: content.title, body: content.body,
        unsent: isPush ? nil : LocalNotices.unsent(in: content)),
      atMost: Self.answerLimit)
  }

  /// The app is in front and shows the same thing itself. A timer rings all the same, as its view may be elsewhere, and so
  /// does an answer that is nowhere but in its notice.
  func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification
  ) async -> UNNotificationPresentationOptions {
    let request = notification.request
    let isAnswer =
      !(request.trigger is UNPushNotificationTrigger)
      && LocalNotices.unsent(in: request.content) != nil
    return request.identifier.hasPrefix(Notice.timers) || request.identifier.hasPrefix("today:")
      || isAnswer ? [.banner, .list, .sound] : []
  }
}
