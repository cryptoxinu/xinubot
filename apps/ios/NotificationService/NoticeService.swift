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
    let id = request.identifier
    UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: [id])
    let alarm = Self.alarm(of: id)
    let identities = KeychainIdentityStore(
      service: PhoneKeychain.service, group: PhoneKeychain.shared)
    let reader = PushReader(
      identities: identities,
      keys: EnclaveVault(service: PhoneKeychain.service, shared: PhoneKeychain.shared))
    guard let keys = (try? identities.identity())?.keys,
      let body = try? reader.open(request.content.userInfo), body.kind != PushReader.withdraw
    else { return deliver(request.content) }

    // Only the task uses these, and hands the result to the system once.
    nonisolated(unsafe) let original = request.content
    nonisolated(unsafe) let hand = deliver
    Task {
      let content = await LocalNotices.push(
        alreadyShown: {
          if let number = body.alarm, let alarm {
            let speaks = alarm.speaks(for: number, now: Date(), standing: AlarmList.standing())
            // The notice behind the alarm stays until somebody has heard that.
            if alarm.isHeard || !speaks {
              UNUserNotificationCenter.current().removePendingNotificationRequests(
                withIdentifiers: [alarm.net])
            }
            if speaks { return true }
          }
          guard body.once == true else { return false }
          return await UNUserNotificationCenter.current().deliveredNotifications().contains {
            $0.request.identifier == id
          }
        },
        previews: {
          guard body.picture != nil else { return .never }
          return await UNUserNotificationCenter.current().notificationSettings().showPreviewsSetting
        },
        prepare: {
          guard let current = try? identities.identity(), current.isBound, current.keys == keys,
            let content = original.mutableCopy() as? UNMutableNotificationContent
          else { return nil }
          let notice = identities.preview(body, for: keys)
          if let words = notice.words { (content.title, content.body) = words }
          if let badge = notice.badge { content.badge = NSNumber(value: badge) }
          content.categoryIdentifier = notice.category ?? ""
          content.threadIdentifier = notice.group ?? ""
          return (content, notice.picture)
        })
      hand(content ?? original)
    }
  }

  /// What the app noted about a real alarm for the same reminder. Without a note the push sounds.
  private static func alarm(of notice: String) -> AlarmRecord? {
    let records = KeychainAlarmRecords(
      service: PhoneKeychain.service, group: PhoneKeychain.shared)
    return (try? records.read())?[notice: notice]
  }
}
