import Foundation
import Look
import SwiftUI
import Testing
import XinuCards
import XinuDemo
import XinuProtocol
import XinuStore
import XinuSync

@testable import XinuFeatures

private let now = Date(timeIntervalSince1970: 1_798_800_000)

private func device(
  _ id: DeviceId, _ name: String, _ kind: DeviceKind = .phone, approves: Bool = true,
  opens: Bool? = nil, isGone: Bool = false, hadKey: Bool? = nil
) -> DeviceRecord {
  DeviceRecord(
    id: id, name: name, kind: kind, state: isGone ? .revoked : .enrolled,
    revokedAt: isGone ? (now - 86_400 * 3).millis : nil, canApprove: approves, opensVault: opens,
    openedVault: hadKey, hostInstalled: false, presence: .offline)
}

private func content(_ change: (inout VaultContent) -> Void = { _ in }) -> VaultContent {
  var content = VaultContent()
  (content.isRead, content.isSetUp, content.opens, content.paper) = (true, true, true, .ready)
  change(&content)
  return content
}

@MainActor @Suite struct VaultOpenersTests {
  private let devices = [
    device("dev_1", "Sam’s iPhone", opens: true), device("dev_2", "Sam’s MacBook", .mac),
    device("dev_3", "Terminal", .cli, approves: false),
    device("dev_4", "Old iPhone", isGone: true, hadKey: true),
    device("dev_5", "Older iPhone", isGone: true),
  ]

  /// Whoever could open the vault stands there, the one that is gone with its key too, and nobody else.
  @Test func everybodyWhoCouldOpenItIsNamed() {
    let all = Opener.all(
      devices, content { $0.asks = ["dev_2"] }, own: "dev_1", now: now)
    #expect(all.map(\.id) == ["dev_1", "dev_2", VaultDesk.paperName, "dev_4"])
    #expect(all.map(\.act) == [nil, .letIn, nil, nil])
    #expect(all.map(\.isOther) == [false, true, false, false])
    #expect(all[1].line == "Asks to be let in" && all[2].line == "Opens the vault too")
    #expect(all[3].isGone && all[3].line.hasSuffix("It still has the key of your vault."))
  }

  /// Only a device that opens the vault can let anybody in.
  @Test func aDeviceThatOpensNothingLetsNobodyIn() {
    let all = Opener.all(
      devices,
      content {
        ($0.opens, $0.asks, $0.paper) = (false, ["dev_1", "dev_2"], .waits)
      }, own: "dev_2", now: now)
    #expect(all.allSatisfy { $0.act == nil })
  }

  @Test func thePageCallsOnlyForWhatWaits() {
    #expect(VaultCall.all(content(), devices, canApprove: true).isEmpty)
    let all = VaultCall.all(
      content { ($0.asks, $0.wereAlways, $0.paper) = (["dev_2"], ["a", "b"], .waits) }, devices,
      canApprove: true)
    #expect(all == [.asks("dev_2", name: "Sam’s MacBook"), .turnOn(2), .paper])
    #expect(all.map(\.route?.surface) == [VaultOpeners.id, VaultTurnOn.id, VaultOpeners.id])
    let closed = content { $0.opens = false }
    #expect(
      VaultCall.all(closed, devices, canApprove: true) == [.waits(byDevice: true, byPaper: true)])
    // What cannot approve says so elsewhere, and pairing again is what helps.
    #expect(VaultCall.all(closed, devices, canApprove: false).isEmpty)
    // Before the set-up nobody opens anything, and nothing is wrong.
    #expect(
      VaultCall.all(content { $0.isSetUp = false }, devices, canApprove: true).isEmpty)
  }

  /// "Removed" never claims more than is true: older backups hold it for some days (rule 34).
  @Test func whatIsRemovedNamesTheBackupsThatHoldIt() {
    let goBy = Date(timeIntervalSince1970: 1_799_400_000)
    let gone = { (sets: [Millis]) in
      StillInBackups(title: "Passport", backups: VaultInBackups(sets: sets, goBy: goBy.millis))
    }
    let day = goBy.formatted(.dateTime.weekday(.wide).day().month(.wide))
    let one = VaultCall.all(content(), devices, canApprove: true, removed: gone([1]))
    #expect(one.map(\.words.title) == ["“Passport” is removed"])
    #expect(one[0].words.line == "One older backup still holds it. It goes by \(day).")
    #expect(one[0].route == nil)
    let two = VaultCall.all(VaultContent(), [], canApprove: false, removed: gone([2, 1]))
    #expect(two[0].words.line == "2 older backups still hold it. They go by \(day).")
  }

  /// `export.words`: nothing short, and nothing that was mistyped, locks the only copy.
  @Test func theWordsOfACopyAreLongAndTypedTwice() {
    func typed(_ first: String, _ again: String) -> Typed {
      var typed = Typed()
      (typed[CopyView.first], typed[CopyView.again]) = (first, again)
      return typed
    }
    let good = typed("four plain words here", "four plain words here")
    #expect(CopyView.isReady(good) && CopyView.missing(good) == nil)
    let other = typed("four plain words here", "four plain words hers")
    #expect(!CopyView.isReady(other) && CopyView.missing(other) == "The two are not the same.")
    for easy in [
      "short", "aaaaaaaaaaaaaa", "123456789012", "password1234", "passwordpassword",
      "abcdeabcdeab", "P@ssw0rd2026!", "qwertyuiop12", "sunshine mountain",
      "correct horse battery staple",
    ] {
      #expect(!CopyView.isReady(typed(easy, easy)))
      #expect(CopyView.missing(typed(easy, easy))?.hasPrefix("That is too easy") == true)
    }
    for mine in ["river/Gate9!teapot", "vK7#pQ2!mN9zRt", "grüne Katze trinkt Tinte"] {
      #expect(CopyView.isReady(typed(mine, mine)), "\(mine)")
    }
    // Nobody is told off while they still type.
    #expect(CopyView.missing(typed("four plain words here", "four")) == nil)
    let place = CopyView.Saved(
      URL(filePath: "/private/File Provider Storage/Vault 2026-12-25.age"), count: 1, left: [])
    #expect(place.line.hasPrefix("“Vault 2026-12-25.age” is in “On My "))
    #expect(place.line.hasSuffix("with 1 thing in it."))
  }

  /// Whoever finds the file can guess without end, so the app offers words that nobody chose.
  @Test func theOfferedWordsAreMadeUp() {
    #expect(Passphrase.words.count == 256 && Set(Passphrase.words).count == 256)
    #expect(Passphrase.words.allSatisfy { (3...7).contains($0.count) })
    let offers = (0..<200).map { _ in Passphrase.offer() }
    #expect(Set(offers).count == offers.count)
    #expect(offers.allSatisfy { $0.split(separator: " ").count == 7 && !Passphrase.isEasy($0) })
  }

  /// What one Face ID signs again stands there whole (VK-7).
  @Test func everyBotAndPlaceIsNamedBeforeItIsTurnedOn() throws {
    var card = try #require(DemoVault.items(now: now).first { $0.kind == .card })
    #expect(
      TurnOnView.line(card, \.capitalized)
        == "Poppy, Post, and Atlas, at market.example and rail.example, up to €100, €500 a month")
    card.lastSigned = VaultSignedScope(
      places: [.site(SitePlace(origin: "http://printer.example.local"))], everyBot: true, bots: [])
    #expect(
      TurnOnView.line(card, \.capitalized).hasPrefix(
        "Every bot, later ones too, at http://printer.example.local"))
    card.lastSigned = nil
    #expect(TurnOnView.line(card, \.capitalized).hasPrefix("Nobody knows"))
  }

  /// "Open" of the two notices leads to their page, and the notice is not answered by it.
  @Test func aNoticeOfTheVaultOpensItsPage() throws {
    let lost = NoticeCard(
      code: "vault_lost_device", text: "", actions: [.open, .ack],
      opens: NoticePlace(place: .lostDevice, id: "dev_4"))
    let actions = NoticeModule.actions(lost, CardStatus())
    guard case .open(let surface, let parameters)? = actions.first?.effect else {
      return #expect(Bool(false), "it answers instead")
    }
    #expect(surface == VaultOpeners.id && parameters == ["device": "dev_4"])
    #expect(actions.map(\.style) == [.main, .plain])
    // A place that a later daemon names opens nothing, and the row says why.
    let later = NoticeCard(
      code: "other", text: "", actions: [.open, .ack], opens: NoticePlace(place: .unknown("later")))
    #expect(NoticeModule.actions(later, CardStatus()).map(\.id) == ["ack"])
    #expect(NoticeModule.isUnknown(later) && !NoticeModule.isUnknown(lost))
    let catalog = Catalog(registrations)
    #expect(catalog.hasSurface(VaultOpeners.id) && catalog.hasSurface(VaultTurnOn.id))
  }
}

@MainActor @Suite struct VaultOpenersPictures {
  nonisolated private static let sizes: [DynamicTypeSize] =
    Size.target == Size.touch ? [.large, .accessibility5] : [.large]

  private func expectAlike(_ name: String, _ size: DynamicTypeSize, _ view: some View) {
    let problems = LookPicture.check(
      view.padding(Space.page), "vault-\(name)-\(size == .large ? "usual" : "largest")",
      size: size)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }

  @Test(arguments: Self.sizes) func openers(size: DynamicTypeSize) {
    let opener = { (id: String, symbol: String, name: String, line: String, act: Opener.Act?) in
      Opener(id: id, symbol: symbol, name: name, line: line, act: act)
    }
    let all = [
      opener("dev_1", "iphone", "Sam’s iPhone", "This phone. Opens the vault.", nil),
      opener("dev_2", "desktopcomputer", "Sam’s MacBook", "Asks to be let in", .letIn),
      opener("recovery", "key.horizontal", "Your recovery key", "Opens the vault too", nil),
      Opener(
        id: "dev_4", symbol: "iphone", name: "Old iPhone",
        line: "Removed 3 days ago. It still has the key of your vault.", isGone: true),
    ]
    expectAlike(
      "openers", size, OpenersView(openers: all, opens: true, act: { _ in }, remove: { _ in }))
    expectAlike(
      "openers-closed", size,
      OpenersView(
        openers: [
          opener("dev_1", "iphone", "Sam’s iPhone", "This phone. Doesn’t open the vault.", nil)
        ],
        opens: false, isClosedForGood: true, act: { _ in }, remove: { _ in }))
  }

  @Test(arguments: Self.sizes) func turnOn(size: DynamicTypeSize) {
    let items = DemoVault.items(now: now).filter { $0.choice == .always || $0.kind == .wifi }
    expectAlike(
      "turn-on", size,
      TurnOnView(items: items, left: [], unticked: [items[1].id], name: \.capitalized) { _ in })
  }

  @Test(arguments: Self.sizes) func copy(size: DynamicTypeSize) {
    expectAlike(
      "copy", size,
      CopyView(typed: .constant(Typed()), offer: "lantern orbit pebble cedar violin harbor mango"))
    expectAlike(
      "copy-saved", size,
      CopyView(
        typed: .constant(Typed()),
        saved: CopyView.Saved(
          name: "Vault 2026-12-25.age", folder: "Downloads", count: 6, left: ["Alarm"])))
  }

  @Test(arguments: Self.sizes) func calls(size: DynamicTypeSize) {
    let calls: [VaultCall] = [
      .asks("dev_2", name: "Sam’s MacBook"), .turnOn(3), .paper,
      .waits(byDevice: true, byPaper: true),
      .removed("Passport", backups: 2, goBy: Date(timeIntervalSince1970: 1_799_400_000)),
    ]
    expectAlike("calls", size, VaultCalls(calls: calls, read: {}) { _ in })
  }
}
