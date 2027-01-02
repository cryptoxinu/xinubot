import CoreGraphics
import Foundation
import ImageIO
import Testing
import UserNotifications

@testable import XinuPlatform

/// A tap on a notice of this device leads where the notice said, on the phone and on the Mac.
@Test func aNoticeCarriesItsPlace() throws {
  let place = try #require(URL(string: "xinubot://mac"))
  let content = LocalNotices.content(
    of: Notice(
      id: "own.quiet-host", title: "Xinu Bot", body: "Open the app to see it",
      category: "reminder", level: .timeSensitive, url: place))
  #expect(content.title == "Xinu Bot" && content.body == "Open the app to see it")
  #expect(content.categoryIdentifier == "reminder")
  #expect(content.interruptionLevel == .timeSensitive)
  #expect(LocalNotices.address(in: content) == place)
  let plain = LocalNotices.content(of: Notice(id: "one", title: "", body: ""))
  #expect(LocalNotices.address(in: plain) == nil && plain.interruptionLevel == .active)
}

/// Nothing else has these words any more, so the notice holds them also where it does not show them.
@Test func aNoticeHoldsAnAnswerThatNothingElseCouldKeep() {
  let unsent = UnsentReply(id: UUID(), action: "say", text: "At noon")
  let content = LocalNotices.content(
    of: Notice(id: "thr_1", title: "", body: "Not sent", unsent: unsent))
  #expect(LocalNotices.unsent(in: content) == unsent && !content.body.contains("noon"))
  #expect(
    LocalNotices.unsent(in: LocalNotices.content(of: Notice(id: "one", title: "", body: ""))) == nil
  )
}

/// "Deny" on a notice names the action, and the notices of one talk stand together.
@Test func aNoticeCarriesItsActionAndItsTalk() {
  let content = LocalNotices.content(
    of: Notice(
      id: "crd_1", title: "", body: "", group: "thr_1", actionId: "act_1", comesOverApp: true))
  #expect(LocalNotices.actionId(in: content) == "act_1" && content.threadIdentifier == "thr_1")
  #expect(LocalNotices.comesOverApp(content))
  let plain = LocalNotices.content(of: Notice(id: "two", title: "", body: ""))
  #expect(LocalNotices.actionId(in: plain) == nil && !LocalNotices.comesOverApp(plain))
}

/// A reminder that nobody hears is none, and everything else stays silent.
@Test func onlyANoticeThatRingsHasASound() {
  let loud = LocalNotices.content(of: Notice(id: "one", title: "", body: "", rings: true))
  let still = LocalNotices.content(of: Notice(id: "two", title: "", body: ""))
  #expect(loud.sound != nil && still.sound == nil)
}

/// Whoever only puts a notice away asked for nothing.
@Test func theSystemsNamesBecomeTheAppsOwn() {
  #expect(LocalNotices.action(named: UNNotificationDefaultActionIdentifier) == NoticeReply.open)
  #expect(LocalNotices.action(named: UNNotificationDismissActionIdentifier) == nil)
  #expect(LocalNotices.action(named: "deny") == "deny")
}

/// Only what this device set for a time is its own: neither a push nor what a Mac was told to show.
@Test func aNoticeOfThisDeviceNamesTheListItComesFrom() throws {
  let place = try #require(URL(string: "xinubot://reminder"))
  let content = LocalNotices.content(
    of: Notice(id: "rem_1", title: "", body: "", url: place, version: 7))
  let time = UNTimeIntervalNotificationTrigger(timeInterval: 60, repeats: false)
  #expect(
    LocalNotices.own(
      UNNotificationRequest(identifier: "rem_1", content: content, trigger: time), hasRung: true)
      == OwnNotice(id: "rem_1", url: place, version: 7, hasRung: true))
  #expect(
    LocalNotices.own(
      UNNotificationRequest(identifier: "rem_1", content: content, trigger: nil), hasRung: true)
      == nil)
}

@Test func aPlainReplacementKeepsTheDeadlineAndActions() throws {
  let place = try #require(URL(string: "xinubot://reminder"))
  let notice = Notice(
    id: "rem_1", title: "A reminder", body: "Water the plants", category: "reminder",
    level: .timeSensitive, rings: true, url: place, comesOverApp: true, version: 7)
  let due = Date(timeIntervalSince1970: 1_900_000_000.25)
  let request = LocalNotices.request(notice, at: due, now: due - 3600)
  let waiting = try #require(LocalNotices.own(request, hasRung: false))
  #expect(waiting.time == .at(due))
  #expect(
    waiting.plain
      == Notice(
        id: "rem_1", title: Notice.plainTitle, body: Notice.plainBody, category: "reminder",
        level: .timeSensitive, rings: true, url: place, comesOverApp: true, version: 7))
  let parts = DateComponents(year: 2029, month: 3, day: 20, hour: 9, minute: 1, second: 30)
  let local = UNNotificationRequest(
    identifier: notice.id, content: LocalNotices.content(of: notice),
    trigger: UNCalendarNotificationTrigger(dateMatching: parts, repeats: false))
  #expect(LocalNotices.own(local, hasRung: false)?.time == .clock(parts))
}

@Test func anOlderTimerAlreadyNamesItsDeadline() throws {
  let timer = Notice(id: "timer:view:fold:1900000000:60", title: "Bake", body: "Fold")
  let request = UNNotificationRequest(
    identifier: timer.id, content: LocalNotices.content(of: timer),
    trigger: UNTimeIntervalNotificationTrigger(timeInterval: 60, repeats: false))
  let waiting = try #require(LocalNotices.own(request, hasRung: false))
  #expect(waiting.time == .at(Date(timeIntervalSince1970: 1_900_000_000)))
}

/// The system can keep an attachment beyond the moment the phone or Mac locks.
@Test func aPictureNeedsBothPreviewChoices() throws {
  let picture = try noticePNG()
  let content = LocalNotices.content(
    of: Notice(id: "one", title: "Mara", body: "Finished", group: "thr_1"))
  for setting in [UNShowPreviewsSetting.never, .whenAuthenticated] {
    LocalNotices.attachAvatar(picture, to: content, previews: setting)
    #expect(content.attachments.isEmpty)
  }
  let plain = LocalNotices.content(
    of: Notice(id: "two", title: Notice.plainTitle, body: Notice.plainBody, group: "thr_1"))
  LocalNotices.attachAvatar(picture, to: plain, previews: .always)
  #expect(plain.attachments.isEmpty)
  LocalNotices.attachAvatar(picture, to: content, previews: .always)
  let attachment = try #require(content.attachments.first)
  defer { try? FileManager.default.removeItem(at: attachment.url) }
  #expect(try Data(contentsOf: attachment.url) == picture)
  #expect(content.userInfo.isEmpty && content.threadIdentifier == "thr_1")
}

@Test func aMissingOrBrokenPictureLeavesTheNoticeAlone() {
  let content = LocalNotices.content(of: Notice(id: "one", title: "Mara", body: "Finished"))
  for picture in [nil, Data(), Data("broken".utf8)] {
    LocalNotices.attachAvatar(picture, to: content, previews: .always)
    #expect(content.attachments.isEmpty)
    #expect(content.title == "Mara" && content.body == "Finished")
  }
}

/// The extension gets the generic push back if the pairing disappeared during either system lookup.
@Test func aPushUsesThePreviewAfterBothLookups() async throws {
  let picture = try noticePNG()
  for unpaired in [false, true] {
    var paired = true
    var allowed = true
    let content = await LocalNotices.push(
      alreadyShown: {
        if unpaired { paired = false }
        return true
      },
      previews: {
        allowed = false
        return .always
      },
      prepare: {
        guard paired else { return nil }
        let content = UNMutableNotificationContent()
        content.title = allowed ? "Mara" : Notice.plainTitle
        content.body = allowed ? "Finished" : Notice.plainBody
        content.sound = .default
        return (content, allowed ? picture : nil)
      })
    defer {
      if let file = content?.attachments.first?.url {
        try? FileManager.default.removeItem(at: file)
      }
    }
    if unpaired {
      #expect(content == nil)
    } else {
      let shown = try #require(content)
      #expect(shown.title == Notice.plainTitle && shown.body == Notice.plainBody)
      #expect(
        shown.attachments.isEmpty && shown.sound == nil && shown.interruptionLevel == .passive)
    }
  }
}

@Test func immediateDeliveryChecksAgainAfterSettingsAndAfterARefusedAttachment() async throws {
  struct Refused: Error {}
  let picture = try noticePNG()
  for refuse in [false, true] {
    var allowed = true
    var attempts = 0
    try await LocalNotices.showNow(
      preparing: {
        allowed
          ? Notice(id: "one", title: "Mara", body: "Finished", picture: picture)
          : Notice(id: "one", title: Notice.plainTitle, body: Notice.plainBody)
      },
      previews: {
        if !refuse { allowed = false }
        return .always
      },
      submit: { request in
        attempts += 1
        let content = request.content
        if refuse && attempts == 1 {
          #expect(content.title == "Mara" && content.attachments.count == 1)
          allowed = false
          throw Refused()
        }
        #expect(content.title == Notice.plainTitle && content.body == Notice.plainBody)
        #expect(content.attachments.isEmpty)
      })
    #expect(attempts == (refuse ? 2 : 1))
  }
}

private func noticePNG() throws -> Data {
  let context = try #require(
    CGContext(
      data: nil, width: 76, height: 76, bitsPerComponent: 8, bytesPerRow: 0,
      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
  )
  let data = NSMutableData()
  let file = try #require(CGImageDestinationCreateWithData(data, "public.png" as CFString, 1, nil))
  CGImageDestinationAddImage(file, try #require(context.makeImage()), nil)
  try #require(CGImageDestinationFinalize(file))
  return data as Data
}
