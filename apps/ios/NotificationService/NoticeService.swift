import UserNotifications
import XinuPlatform
import XinuSecurity

/// Puts the words of a push in the place of the generic line, on this phone and only where the owner wants them. On any
/// failure the push stays as it came. It keeps nothing and writes no log.
final class NoticeService: UNNotificationServiceExtension {
  override func didReceive(
    _ request: UNNotificationRequest,
    withContentHandler deliver: @escaping (UNNotificationContent) -> Void
  ) {
    // This phone may have set the same one by itself, for the case that nothing comes. It has come.
    let center = UNUserNotificationCenter.current()
    let id = request.identifier
    center.removePendingNotificationRequests(withIdentifiers: [id])
    let reader = PushReader(
      identities: KeychainIdentityStore(
        service: PhoneKeychain.service, group: PhoneKeychain.shared),
      keys: EnclaveVault(service: PhoneKeychain.service, shared: PhoneKeychain.shared))
    guard let notice = reader.notice(request.content.userInfo),
      let content = request.content.mutableCopy() as? UNMutableNotificationContent
    else { return deliver(request.content) }
    if let words = notice.words { (content.title, content.body) = words }
    if let badge = notice.badge { content.badge = NSNumber(value: badge) }
    content.categoryIdentifier = notice.category ?? ""
    content.threadIdentifier = notice.group ?? ""
    guard let picture = notice.picture, notice.words != nil else {
      return Self.finish(content, once: notice.once, id: id, deliver: deliver)
    }
    nonisolated(unsafe) let said = content
    nonisolated(unsafe) let hand = deliver
    center.getNotificationSettings { settings in
      LocalNotices.attachAvatar(picture, to: said, previews: settings.showPreviewsSetting)
      Self.finish(said, once: notice.once, id: id, deliver: hand)
    }
  }

  private static func finish(
    _ content: UNMutableNotificationContent, once: Bool, id: String,
    deliver: @escaping (UNNotificationContent) -> Void
  ) {
    guard once else { return deliver(content) }
    // Both are handed on once, and nothing here touches them after that.
    nonisolated(unsafe) let said = content
    nonisolated(unsafe) let hand = deliver
    UNUserNotificationCenter.current().getDeliveredNotifications { shown in
      if shown.contains(where: { $0.request.identifier == id }) {
        said.sound = nil
        said.interruptionLevel = .passive
      }
      hand(said)
    }
  }
}
