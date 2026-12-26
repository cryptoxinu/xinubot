import Foundation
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
