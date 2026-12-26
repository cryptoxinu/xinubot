import Foundation
import UserNotifications

/// What both apps do with the notices of the system in the same way. Each has its own part around it: the phone the push
/// service and the places, the Mac nothing but this.
public final class LocalNotices: Sendable {
  public static let addressKey = "xinu.url"
  private static let actionKey = "xinu.action"
  private static let overKey = "xinu.over"
  private static let versionKey = "xinu.version"
  private let answers = NoticeReplies()
  private var center: UNUserNotificationCenter { .current() }

  public init() {}

  // MARK: Permission

  public func permission() async -> NoticePermission {
    switch await center.notificationSettings().authorizationStatus {
    case .notDetermined: .notAsked
    case .denied: .refused
    default: .allowed
    }
  }

  public func askPermission() async -> Bool {
    (try? await center.requestAuthorization(options: [.alert, .badge, .sound])) ?? false
  }

  // MARK: Showing and taking back

  /// The system itself puts a request in the place of one with the same identifier, whether that was pushed, is on the
  /// screen or still waits.
  public func show(_ notice: Notice) async { try? await add(notice, nil) }

  public func schedule(_ notice: Notice, at date: Date) async throws {
    let wait = max(date.timeIntervalSinceNow, 1)
    try await add(notice, UNTimeIntervalNotificationTrigger(timeInterval: wait, repeats: false))
  }

  /// When the clock of the device shows it, also after the owner took the device to another zone.
  public func schedule(_ notice: Notice, atClock parts: DateComponents) async throws {
    try await add(notice, UNCalendarNotificationTrigger(dateMatching: parts, repeats: false))
  }

  public func add(_ notice: Notice, _ trigger: UNNotificationTrigger?) async throws {
    try await center.add(
      UNNotificationRequest(
        identifier: notice.id, content: Self.content(of: notice), trigger: trigger))
  }

  static func content(of notice: Notice) -> UNMutableNotificationContent {
    let content = UNMutableNotificationContent()
    content.title = notice.title
    content.body = notice.body
    content.categoryIdentifier = notice.category ?? ""
    content.threadIdentifier = notice.group ?? ""
    if notice.rings { content.sound = .default }
    if let url = notice.url { content.userInfo[addressKey] = url.absoluteString }
    if let action = notice.actionId { content.userInfo[actionKey] = action }
    if notice.comesOverApp { content.userInfo[overKey] = true }
    if let version = notice.version { content.userInfo[versionKey] = version }
    content.interruptionLevel =
      switch notice.level {
      case .passive: .passive
      case .active: .active
      case .timeSensitive: .timeSensitive
      }
    return content
  }

  public func withdraw(_ ids: [String]) async {
    center.removeDeliveredNotifications(withIdentifiers: ids)
    center.removePendingNotificationRequests(withIdentifiers: ids)
  }

  public func delivered() async -> [String] {
    await center.deliveredNotifications().map(\.request.identifier)
  }

  public func pending() async -> [String] {
    await center.pendingNotificationRequests().map(\.identifier)
  }

  public func own() async -> [OwnNotice] {
    let waiting = await center.pendingNotificationRequests().compactMap {
      Self.own($0, hasRung: false)
    }
    return await center.deliveredNotifications().compactMap { Self.own($0.request, hasRung: true) }
      + waiting
  }

  /// What came from the daemon has no trigger of this device: a push has its own, and what a Mac shows at once has none.
  static func own(_ request: UNNotificationRequest, hasRung: Bool) -> OwnNotice? {
    guard let trigger = request.trigger, !(trigger is UNPushNotificationTrigger) else { return nil }
    return OwnNotice(
      id: request.identifier, url: address(in: request.content),
      version: request.content.userInfo[versionKey] as? Int, hasRung: hasRung)
  }

  public func setBadge(_ count: Int) async { try? await center.setBadgeCount(count) }

  // MARK: Categories and what the owner answers

  public func set(categories: [NoticeCategory]) async {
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

  public func replies() -> AsyncStream<NoticeReply> { answers.stream() }

  public func finished(_ reply: NoticeReply) { answers.finish(reply) }

  /// Hands the reply to the app and returns when it is done with it, or at the limit.
  public func carry(_ reply: NoticeReply, atMost limit: Duration) async {
    await answers.carry(reply, atMost: limit)
  }

  /// What the system calls an answer, in the words of the app. Nil when the owner only put the notice away.
  public static func action(named identifier: String) -> String? {
    switch identifier {
    case UNNotificationDismissActionIdentifier: nil
    case UNNotificationDefaultActionIdentifier: NoticeReply.open
    default: identifier
    }
  }

  /// Where a notice leads that this device made itself.
  public static func address(in content: UNNotificationContent) -> URL? {
    (content.userInfo[addressKey] as? String).flatMap { URL(string: $0) }
  }

  public static func actionId(in content: UNNotificationContent) -> String? {
    content.userInfo[actionKey] as? String
  }

  public static func comesOverApp(_ content: UNNotificationContent) -> Bool {
    content.userInfo[overKey] as? Bool == true
  }
}
