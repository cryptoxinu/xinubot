import Foundation
import Look
import SwiftUI
import Testing
import XinuCards
import XinuCardsTesting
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
    #expect(all == [.asks("dev_2", name: "Sam’s MacBook"), .turnOn(2, .restore), .paper])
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

  /// Also before the set-up and where nothing opens: the things are saved all the same (R-691).
  @Test func whatNoDeviceSeesIsSaidOnEveryone() throws {
    let hidden = { (setUp: Bool, opens: Bool) in
      content {
        ($0.isSetUp, $0.opens) = (setUp, opens)
        $0.unseen = VaultUnseen(items: 2, digest: "ab")
      }
    }
    for (setUp, opens) in [(true, true), (true, false), (false, false)] {
      let calls = VaultCall.all(hidden(setUp, opens), devices, canApprove: false)
      #expect(calls == [.unseen(2)] && calls[0].route?.surface == VaultUnseenSheet.id)
      #expect(calls[0].words.title == "2 things can’t be seen on any device")
    }
    #expect(VaultCall.all(VaultContent(), devices, canApprove: true).isEmpty, "nothing is read yet")
    #expect(UnseenView.line(1, mayShow: false).hasSuffix("on a device that can approve."))
    let notice = NoticeCard(
      code: "vault_unseen", text: "", actions: [.open, .ack],
      opens: NoticePlace(place: .vaultUnseen))
    guard case .open(let surface, _)? = NoticeModule.actions(notice, CardStatus()).first?.effect
    else {
      Issue.record("it answers instead")
      return
    }
    #expect(surface == VaultUnseenSheet.id && Catalog(registrations).hasSurface(surface))
  }

  /// R-728: a line in a talk opens the item on this device. One without a name opens nothing.
  @Test func anItemOpensFromATalk() throws {
    func effect(_ id: String?) -> ActionEffect? {
      NoticeModule.actions(
        NoticeCard(
          code: "vault_item", text: "", actions: [.open, .ack],
          opens: NoticePlace(place: .vaultItem, id: id)), CardStatus()
      ).first?.effect
    }
    guard case .open(let surface, let parameters)? = effect("itm_1") else {
      Issue.record("it answers instead")
      return
    }
    #expect(surface == VaultItemSheet.id && parameters == ["item": "itm_1"])
    #expect(Catalog(registrations).hasSurface(surface))
    if case .open? = effect(nil) { Issue.record("it opens an item without a name") }
  }

  /// The page of an item and the sheet over a talk read different parameters, so each has a name of its own. Under one
  /// name the page came first, and a notice opened it with nothing in it.
  @Test func thePageAndTheSheetOfAnItemAreTwoSurfaces() async throws {
    let catalog = Catalog(registrations)
    #expect(catalog.problems.isEmpty)
    #expect(catalog.hasSurface(VaultItemSurface.id) && catalog.hasSurface(VaultItemSheet.id))

    let notice = NoticeCard(
      code: "vault_item", text: "", actions: [.open, .ack],
      opens: NoticePlace(place: .vaultItem, id: "itm_1"))
    let effect = try #require(NoticeModule.actions(notice, CardStatus()).first?.effect)
    let fromNotice = Stage(host: HarnessHost(), catalog: catalog)
    await fromNotice.perform(effect, card: nil)
    #expect(fromNotice.surface == VaultItemSheet.route("itm_1") && fromNotice.pageSurface == nil)

    let fromChip = Stage(host: HarnessHost(), catalog: catalog)
    await fromChip.perform(VaultItemSurface.open("itm_1"), card: nil)
    #expect(
      fromChip.pageSurface
        == SurfaceRoute(surface: VaultItemSurface.id, parameters: ["id": "itm_1"]))
    #expect(fromChip.surface == nil)
  }

  /// The page of an item and the sheet over a talk read different parameters, so each has a name of its own. Under one
  /// name the page came first, and a notice opened it with nothing in it.
  @Test func thePageAndTheSheetOfAnItemAreTwoSurfaces() async throws {
    let catalog = Catalog(registrations)
    #expect(catalog.problems.isEmpty)
    #expect(catalog.hasSurface(VaultItemSurface.id) && catalog.hasSurface(VaultItemSheet.id))

    let notice = NoticeCard(
      code: "vault_item", text: "", actions: [.open, .ack],
      opens: NoticePlace(place: .vaultItem, id: "itm_1"))
    let effect = try #require(NoticeModule.actions(notice, CardStatus()).first?.effect)
    let fromNotice = Stage(host: HarnessHost(), catalog: catalog)
    await fromNotice.perform(effect, card: nil)
    #expect(fromNotice.surface == VaultItemSheet.route("itm_1") && fromNotice.pageSurface == nil)

    let fromChip = Stage(host: HarnessHost(), catalog: catalog)
    await fromChip.perform(VaultItemSurface.open("itm_1"), card: nil)
    #expect(
      fromChip.pageSurface
        == SurfaceRoute(surface: VaultItemSurface.id, parameters: ["id": "itm_1"]))
    #expect(fromChip.surface == nil)
  }

  /// It says where they came from, and comes before what was the owner's.
  @Test func whatAStrangerLeftIsSaidAsThat() {
    let left = content {
      $0.isSetUp = false
      ($0.unseen, $0.notYours) = (
        VaultUnseen(items: 2, digest: "ab"), VaultUnseen(items: 1, digest: "cd")
      )
    }
    let calls = VaultCall.all(left, devices, canApprove: false)
    #expect(calls == [.notYours(1), .unseen(2)])
    #expect(calls[0].words.title == "One thing came from a device that wasn’t yours")
    #expect(calls.map(\.route?.surface) == [VaultUnseenSheet.id, VaultUnseenSheet.id])
    #expect(calls[0].route != calls[1].route)
    #expect(UnseenView.strangeLine(1, mayShow: true).contains("throw it away. If you want to look"))
    // Only what another device still shows is to be looked for there.
    #expect(VaultWords.savedUnseen != VaultWords.savedElsewhere)
    #expect(!VaultWords.savedUnseen.contains("another"))
  }

  @Test func onlyAReadyKeyIsOfferedForRecovery() throws {
    for known in [devices, []] {
      let ready = content { $0.opens = false }
      let calls = VaultCall.all(ready, known, canApprove: true)
      let available = try #require(calls.first)
      #expect(available.words.line.contains("recovery key"))
      for locked in [
        content { ($0.opens, $0.paper) = (false, .waits) },
        content { ($0.opens, $0.paper) = (false, nil) },
      ] {
        let waiting = VaultCall.all(locked, known, canApprove: true)
        #expect(waiting == [.waits(byDevice: !known.isEmpty, byPaper: false)])
        let call = try #require(waiting.first)
        #expect(!call.words.line.contains("recovery key"))
      }
    }
  }

  /// Set up, and nothing opens it: that is neither a vault before its beginning nor one that another device opens.
  @Test func aVaultThatNothingOpensHasAWayOnOfItsOwn() throws {
    let lost = content { ($0.opens, $0.isClosed, $0.paper) = (false, true, nil) }
    let calls = VaultCall.all(lost, devices, canApprove: true)
    #expect(calls == [.closed] && calls[0].route?.surface == VaultOpeners.id)
    let item = try #require(DemoVault.items(now: now).first)
    let words = InTheWay(item, lost, isLive: true, setsUp: true)?.words
    #expect(words == Words.problem(VaultProblem.closed))
    #expect(words != Words.problem(VaultProblem.cannotOpen))
    // Where nobody knows of a device that opens it, the owner still hears what helps.
    let alone = content { ($0.opens, $0.paper) = (false, nil) }
    let call = VaultCall.all(alone, [], canApprove: true)
    #expect(call == [.waits(byDevice: false, byPaper: false)])
    #expect(call[0].words.line.hasPrefix("Let it in on a device that opens the vault"))
  }

  /// The list says why something is off "Always": the Mac was restored, or there is a new value.
  @Test func theListSaysWhyItAsksAgain() {
    func call(_ renewed: Set<ItemId>) -> VaultCall? {
      VaultCall.all(
        content { ($0.wereAlways, $0.renewed) = (["a", "b"], renewed) }, devices, canApprove: true
      ).first
    }
    #expect(call([]) == .turnOn(2, .restore))
    #expect(call([])?.words.title == "2 items ask you each time again")
    #expect(VaultCall.turnOn(1, .restore).words.title == "1 item asks you each time again")
    #expect(call(["a", "b"]) == .turnOn(2, .newValue))
    #expect(call(["a"]) == .turnOn(2, .both))
    #expect(call(["a", "b"])?.words.line.contains("new values") == true)
    #expect(VaultCall.turnOn(1, .newValue).words.line.hasPrefix("It has a new value"))
    let gone = { (gone: Set<ItemId>) in
      VaultCall.all(
        content { ($0.wereAlways, $0.deviceGone) = (["a", "b"], gone) }, devices, canApprove: true
      ).first
    }
    #expect(gone(["a", "b"]) == .turnOn(2, .deviceGone) && gone(["a"]) == .turnOn(2, .several))
    #expect(
      VaultCall.turnOn(1, .deviceGone).words.line.hasPrefix("The device you approved it on was"))
  }

  /// "Removed" never claims more than is certain: a backup goes once a newer one was checked, and a disk can stay away for
  /// longer than any day that could be named (rule 34).
  @Test func whatIsRemovedNamesTheBackupsThatHoldIt() {
    let goBy = Date(timeIntervalSince1970: 1_799_400_000)
    let made = Date(timeIntervalSince1970: 1_798_700_000)
    let gone = { (sets: [Date], isAway: Bool?) in
      StillInBackups(
        title: "Passport",
        backups: VaultInBackups(sets: sets.map(\.millis), goBy: goBy.millis, isAway: isAway))
    }
    func day(_ date: Date) -> String {
      date.formatted(.dateTime.weekday(.wide).day().month(.wide))
    }
    let one = VaultCall.all(content(), devices, canApprove: true, removed: gone([made], nil))
    #expect(one.map(\.words.title) == ["“Passport” is removed"])
    #expect(
      one[0].words.line
        == "The backup from \(day(made)) still holds it. It goes once a newer backup is made and checked, not before \(day(goBy))."
    )
    #expect(one[0].route == nil)
    let two = VaultCall.all(
      VaultContent(), [], canApprove: false, removed: gone([made, made - 86_400], true))
    #expect(
      two[0].words.line
        == "2 backups, up to the one from \(day(made)), still hold it. They go once a newer backup is made and checked, not before \(day(goBy)). Your backup disk is away. Until it is connected, they stay."
    )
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
    card.limit?.shops = ["https://rail.example"]
    #expect(TurnOnView.line(card, \.capitalized).hasSuffix("a month, only at rail.example"))
    card.limit?.shops = nil
    card.lastSigned = VaultSignedScope(
      places: [.site(SitePlace(origin: "http://printer.example.local"))], everyBot: true, bots: [])
    #expect(
      TurnOnView.line(card, \.capitalized).hasPrefix(
        "Every bot, later ones too, at http://printer.example.local"))
    card.lastSigned = nil
    #expect(
      TurnOnView.line(card, \.capitalized)
        == "Your previous permissions couldn’t be recovered. "
        + "Go back to the Vault list and open this item to set up “Always” again.")
  }

  @Test func aRefreshCannotChangeWhichItemsAreTurnedOn() throws {
    let items = DemoVault.items(now: now).filter { $0.lastSigned != nil }
    var login = try #require(items.first { $0.kind == .login })
    var card = try #require(items.first { $0.kind == .card })
    login.choice = .ask
    card.choice = .ask
    let reviewed = [login]
    #expect(TurnOnView.submission(reviewed: reviewed, current: reviewed) == reviewed)
    #expect(TurnOnView.submission(reviewed: reviewed, current: [login, card]) == nil)
    #expect(TurnOnView.submission(reviewed: reviewed, current: [card]) == nil)
    login.version += 1
    #expect(TurnOnView.submission(reviewed: reviewed, current: [login]) == nil)
    var changedScope = reviewed[0]
    changedScope.lastSigned = card.lastSigned
    #expect(TurnOnView.submission(reviewed: reviewed, current: [changedScope]) == nil)
    #expect(TurnOnView.submission(reviewed: [], current: [card]) == nil)
    #expect(TurnOnView.submission(reviewed: reviewed, current: []) == nil)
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

  private func expectAlike(
    _ name: String, _ size: DynamicTypeSize, _ view: some View, hasField: Bool = false
  ) {
    let problems = LookPicture.check(
      view.padding(Space.page), "vault-\(name)-\(size == .large ? "usual" : "largest")",
      size: size, hasField: hasField)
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
        opens: false, isClosed: true, act: { _ in }, remove: { _ in }))
  }

  @Test(arguments: Self.sizes) func turnOn(size: DynamicTypeSize) {
    var items = DemoVault.items(now: now).filter { $0.choice == .always || $0.kind == .wifi }
    for index in items.indices { items[index].choice = .ask }
    let review = TurnOnView(
      items: items, left: [], unticked: [items[1].id], name: \.capitalized,
      keepAsking: { _ in }, tick: { _ in })
    #expect(review.picked.map(\.id) == [items[0].id])
    expectAlike(
      "turn-on", size,
      VStack(spacing: Space.page) {
        review
        review.confirmation { _ in }
      })
  }

  /// The longest reason, over the list and on the page that it opens.
  @Test(arguments: Self.sizes) func deviceGone(size: DynamicTypeSize) {
    var items = DemoVault.items(now: now).filter { $0.choice == .always }
    for index in items.indices { items[index].choice = .ask }
    let shown = Array(items.prefix(1))
    expectAlike(
      "device-gone", size,
      VStack(spacing: Space.page) {
        VaultCalls(calls: [.turnOn(3, .deviceGone)], read: {}) { _ in }
        TurnOnView(
          items: shown, left: [], unticked: [], why: .deviceGone, name: \.capitalized,
          keepAsking: { _ in }, tick: { _ in })
      })
  }

  @Test(arguments: Self.sizes) func copy(size: DynamicTypeSize) {
    expectAlike(
      "copy", size,
      CopyView(typed: .constant(Typed()), offer: "lantern orbit pebble cedar violin harbor mango"),
      hasField: true)
    expectAlike(
      "copy-saved", size,
      CopyView(
        typed: .constant(Typed()),
        saved: CopyView.Saved(
          name: "Vault 2026-12-25.age", folder: "Downloads", count: 6, left: ["Alarm"])))
  }

  @Test(arguments: Self.sizes) func unseen(size: DynamicTypeSize) {
    expectAlike(
      "unseen", size,
      VStack(spacing: Space.page) {
        VaultCalls(calls: [.unseen(3)], read: {}) { _ in }
        UnseenView(count: 3, mayShow: true)
        UnseenView.button(3) {}
      })
  }

  @Test(arguments: Self.sizes) func notYours(size: DynamicTypeSize) {
    expectAlike(
      "not-yours", size,
      VStack(spacing: Space.page) {
        VaultCalls(calls: [.notYours(1)], read: {}) { _ in }
        UnseenView(count: 1, mayShow: true, isStrange: true)
        StrangeActs(count: 1, show: {}) {}
      })
  }

  @Test(arguments: Self.sizes) func calls(size: DynamicTypeSize) {
    let calls: [VaultCall] = [
      .asks("dev_2", name: "Sam’s MacBook"), .turnOn(3, .restore), .paper,
      .waits(byDevice: true, byPaper: false),
      .removed(
        "Passport",
        VaultInBackups(sets: [1_798_700_000_000, 1_798_600_000_000], goBy: 1_799_400_000_000)),
    ]
    expectAlike("calls", size, VaultCalls(calls: calls, read: {}) { _ in })
  }
}
