import CryptoKit
import Foundation
import Testing
import XinuCompat
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuSigning
import XinuStore
import XinuVaultBox
import XinuVerify

@testable import XinuSync

/// Made up, like every value in these tests.
let madeUpSecret = "Heron#Mast77"
let shop = VaultPlace.site(SitePlace(origin: "https://shop.example"))

func login(
  _ id: ItemId = "itm_1", _ choice: VaultChoice = .ask, places: [VaultPlace] = [shop],
  everyBot: Bool = true, bots: [Slug] = [], limit: CardLimit? = nil
) -> VaultItem {
  VaultItem(
    id: id, space: "personal", kind: .login, title: "Shop", hint: VaultHint(user: "sam"),
    fields: [
      VaultFieldShown(name: "user", secret: false, value: "sam"),
      VaultFieldShown(name: "password", secret: true),
    ], places: places, everyBot: everyBot, bots: bots, version: 1, choice: choice, limit: limit,
    count: 0, isProvisional: true, uses: 0, createdAt: 1, updatedAt: 1)
}

let madeUpLogin = [
  (name: "user", secret: false, value: "sam"),
  (name: "password", secret: true, value: madeUpSecret),
]

@MainActor @Suite struct VaultDeskTests {
  let daemon = FakeDaemon()

  /// Opens the app on a vault with one login in it.
  private func open(
    setUp: Bool = true, _ item: VaultItem = login(), clock: any Clock<Duration> = StoppedClock(),
    setsUp: Bool = true
  ) async throws -> (Device, Workspace) {
    let device = try await Device(daemon, id: "dev_1", clock: clock, setsUpVault: setsUp)
    let pub = try device.vault.vaultKey(device.keys)
    if setUp {
      try await daemon.setUpVault(for: "dev_1", vaultPub: pub)
    } else {
      await daemon.beginWithNewVault()
    }
    try await daemon.keep(item, madeUpLogin)
    let workspace = try await device.open()
    try await eventually("the list") { workspace.secrets.item(item.id) != nil }
    return (device, workspace)
  }

  private func prompts(_ device: Device) -> [String] { device.vault.state.withLock { $0.prompts } }

  /// Every byte that the app has sent.
  private func sent() async -> String {
    await daemon.seen.map { $0.path + String(decoding: $0.body, as: UTF8.self) }.joined()
  }

  /// The first key of the vault waits for an update as each later one does.
  @Test func theSetUpWaitsForAnUpdate() async throws {
    let (device, workspace) = try await open(setUp: false)
    await daemon.turn { $0.room.isUpdating = true }
    let item = try #require(workspace.secrets.item("itm_1"))
    await #expect(throws: VaultProblem.updateFirst) { try await workspace.secrets.show(item) }
    #expect(prompts(device).isEmpty)
    await daemon.turn { $0.room.isUpdating = false }
    try await workspace.secrets.show(item)
    #expect(workspace.secrets.shown?.text("password") == madeUpSecret)
    await workspace.close()
  }

  /// `show.on_device`: one prompt, then the value is on this device and nowhere else.
  @Test func aValueIsShownOnThisDeviceAlone() async throws {
    let (device, workspace) = try await open()
    let item = try #require(workspace.secrets.item("itm_1"))
    try await workspace.secrets.show(item, for: 30)
    let shown = try #require(workspace.secrets.shown)
    #expect(shown.text("password") == madeUpSecret && shown.seconds == 30)
    #expect(prompts(device) == ["Show Shop"])
    #expect(await !sent().contains(madeUpSecret))
    #expect(try await workspace.store.outbox().isEmpty)
    workspace.secrets.hide()
    #expect(workspace.secrets.shown == nil)
    await workspace.close()
  }

  @Test func aValueGoesByItselfAndWithTheApp() async throws {
    let (_, workspace) = try await open(clock: QuickClock())
    let item = try #require(workspace.secrets.item("itm_1"))
    try await workspace.secrets.show(item, for: 15)
    try await eventually("its time is over") { workspace.secrets.shown == nil }
    try await workspace.secrets.show(item, for: 15)
    let before = workspace.secrets.leaves
    await workspace.left()
    #expect(workspace.secrets.shown == nil && workspace.secrets.leaves == before + 1)
    await workspace.close()
  }

  /// The face takes a while. What it opens must not wait on the screen for the owner to come back.
  @Test func nothingIsShownWhenTheAppWentAwayMeanwhile() async throws {
    let (device, workspace) = try await open()
    let item = try #require(workspace.secrets.item("itm_1"))
    device.vault.state.withLock { $0.whileAsked = { await workspace.left() } }
    try await workspace.secrets.show(item)
    #expect(workspace.secrets.shown == nil)
    device.vault.state.withLock { $0.nextPrompt = .cancel }
    await #expect(throws: WorkspaceError.notSigned) { try await workspace.secrets.show(item) }
    await workspace.close()
  }

  /// The link stays live on the screen while a hole in the log is closed, and what changed meanwhile has no event here.
  @Test func theListIsReadAgainAfterEachConnection() async throws {
    let (_, workspace) = try await open()
    await daemon.turn {
      $0.room.kept[0].item.title = "Shop by the harbour"
      $0.cut(TransportError.closed(4409))
    }
    try await eventually("the new title") {
      workspace.secrets.item("itm_1")?.title == "Shop by the harbour"
    }
    await workspace.close()
  }

  /// The store tells of the list that was just read; that is no reason to ask for it again.
  @Test func oneConnectionReadsTheListOnce() async throws {
    let (_, workspace) = try await open()
    func messages() async -> Int { await daemon.seen.count { $0.path.hasSuffix("/messages") } }
    func reads() async -> Int { await daemon.seen.count { $0.path == "/vault/items" } }
    // The first connection also brings the event of the item, which is a reason.
    try await workspace.say("after the first connection")
    try await eventually("the Mac has it") { await messages() == 1 }
    let before = await reads()
    await daemon.turn { $0.cut(TransportError.closed(4409)) }
    try await eventually("the list is read") { await reads() > before }
    try await workspace.say("after the second one")
    try await eventually("the Mac has this too") { await messages() == 2 }
    #expect(await reads() == before + 1)
    await workspace.close()
  }

  /// `keys.setup`: the first signature brings the owner's key along, and the owner is asked once.
  @Test func theFirstSignatureSetsUpTheVault() async throws {
    let (device, workspace) = try await open(setUp: false)
    #expect(await !daemon.isVaultSetUp)
    try await eventually("the list says so") { workspace.secrets.content.isRead }
    _ = try await workspace.resumeForTest()
    #expect(prompts(device).count == 1)
    #expect(prompts(device).first?.contains("This also sets up your vault.") == true)
    try await eventually("set up") { await daemon.isVaultSetUp }
    try await eventually("known here") { workspace.secrets.content.opens }
    // The private half went to the Mac only closed for this device.
    let item = try #require(workspace.secrets.item("itm_1"))
    try await workspace.secrets.show(item)
    #expect(workspace.secrets.shown?.text("password") == madeUpSecret)
    _ = try await workspace.resumeForTest()
    #expect(prompts(device).last?.contains("vault") == false)
    await workspace.close()
  }

  /// Until the recovery key opens the vault too, no ordinary approval may close it for all but this device (VK-1).
  @Test func anOrdinaryApprovalLeavesNoVaultBehindWhileTheSwitchIsOff() async throws {
    #expect(!VaultSetUp.isOn)
    let (device, workspace) = try await open(setUp: false, setsUp: VaultSetUp.isOn)
    try await eventually("the list says so") { workspace.secrets.content.isRead }
    _ = try await workspace.resumeForTest()
    #expect(prompts(device).count == 1)
    #expect(prompts(device).first?.contains("vault") == false)
    let item = try #require(workspace.secrets.item("itm_1"))
    await #expect(throws: VaultProblem.notYet) { try await workspace.secrets.show(item) }
    var wish = VaultWish(of: item)
    wish.choice = .always
    await #expect(throws: VaultProblem.notYet) {
      try await workspace.secrets.choose(wish, for: item, reason: "")
    }
    // Nobody was asked for a face in vain, and nothing went out that would set it up.
    #expect(prompts(device).count == 1)
    #expect(await !sent().contains("vault_setup"))
    #expect(await !daemon.isVaultSetUp)
    await workspace.close()
  }

  @Test func showingSomethingFirstSetsItUpToo() async throws {
    let (device, workspace) = try await open(setUp: false)
    let item = try #require(workspace.secrets.item("itm_1"))
    try await workspace.secrets.show(item)
    #expect(workspace.secrets.shown?.text("password") == madeUpSecret)
    #expect(prompts(device).count == 1)
    #expect(await daemon.isVaultSetUp)
    await workspace.close()
  }

  /// `choice.always_signed`: one prompt opens the item, closes its key for the Mac and signs that.
  @Test func alwaysIsSignedAndLetsTheMacIn() async throws {
    let (device, workspace) = try await open()
    let desk = try #require(workspace.secrets)
    var wish = VaultWish(of: try #require(desk.item("itm_1")))
    wish.choice = .always
    try await desk.choose(
      wish, for: try #require(desk.item("itm_1")), reason: "Poppy can sign in without asking.")
    #expect(prompts(device) == ["Poppy can sign in without asking."])
    #expect(await daemon.openToTheMac == ["itm_1"])
    try await eventually("in the list") { desk.item("itm_1")?.choice == .always }

    // Taking it back asks nobody, and holds when it returns.
    wish.choice = .ask
    try await desk.choose(wish, for: try #require(desk.item("itm_1")), reason: "")
    #expect(await daemon.openToTheMac.isEmpty)
    #expect(prompts(device).count == 1)
    #expect(await !sent().contains(madeUpSecret))
    await workspace.close()
  }

  @Test func aChoiceForAnOlderItemIsRefused() async throws {
    let (_, workspace) = try await open()
    let desk = try #require(workspace.secrets)
    var old = try #require(desk.item("itm_1"))
    old.version = 7
    var wish = VaultWish(of: old)
    wish.choice = .always
    await #expect(throws: VaultProblem.changed) {
      try await desk.choose(wish, for: old, reason: "")
    }
    try await daemon.silence(host: true)
    await #expect(throws: VaultProblem.notReady) {
      try await desk.choose(wish, for: try #require(desk.item("itm_1")), reason: "")
    }
    #expect(await daemon.openToTheMac.isEmpty)
    await workspace.close()
  }

  /// The daemon calls it something else than what lies in the seal: nobody is asked for a face (VK-15).
  @Test func whatIsSignedForIsWhatIsSeen() async throws {
    let (device, workspace) = try await open()
    let desk = try #require(workspace.secrets)
    let item = try #require(desk.item("itm_1"))
    var wish = VaultWish(of: item)
    wish.choice = .always
    var others: [VaultItem] = [item, item, item]
    others[0].kind = .membership
    others[1].space = "work"
    others[2].fields.removeFirst()
    for other in others {
      await #expect(throws: VaultProblem.another) {
        try await desk.choose(wish, for: other, reason: "")
      }
    }
    #expect(prompts(device).isEmpty)
    // The user name lies closed in the seal, so it is only known after the face.
    var user = item
    user.fields[0].value = "kim"
    await #expect(throws: VaultProblem.another) {
      try await desk.choose(wish, for: user, reason: "")
    }
    #expect(await daemon.openToTheMac.isEmpty)
    // Another name can be right. The owner is shown the one of before, and then it counts.
    var renamed = item
    renamed.title = "Library card"
    let asked = prompts(device).count
    await #expect(throws: VaultProblem.renamed("Shop")) {
      try await desk.choose(wish, for: renamed, reason: "")
    }
    #expect(prompts(device).count == asked)
    try await desk.choose(wish, for: renamed, former: "Shop", reason: "")
    #expect(await daemon.openToTheMac == ["itm_1"])
    await workspace.close()
  }

  /// `choice.back_at_once` on the screen: while Xinu Host is away the item says that it is closing (VK-5).
  @Test func anItemIsClosingUntilTheMacHasAnswered() async throws {
    let (_, workspace) = try await open()
    let desk = try #require(workspace.secrets)
    var wish = VaultWish(of: try #require(desk.item("itm_1")))
    wish.choice = .always
    try await desk.choose(wish, for: try #require(desk.item("itm_1")), reason: "")
    try await eventually("in the list") { desk.item("itm_1")?.choice == .always }
    try await daemon.silence(host: true)
    wish.choice = .ask
    try await desk.choose(wish, for: try #require(desk.item("itm_1")), reason: "")
    try await eventually("closing") { desk.item("itm_1")?.closing == true }
    #expect(desk.item("itm_1")?.choice == .ask)
    #expect(await daemon.openToTheMac == ["itm_1"])
    try await daemon.silence(host: false)
    try await eventually("closed") { desk.item("itm_1")?.closing == nil }
    #expect(await daemon.openToTheMac.isEmpty)
    await workspace.close()
  }

  #if os(macOS)
    /// Another app comes to the front of the Mac (VK-18).
    @Test func aValueGoesWhenAnotherAppComesToTheFront() async throws {
      let (_, workspace) = try await open()
      let item = try #require(workspace.secrets.item("itm_1"))
      let name = try #require(Compat.leftFront)
      try await workspace.secrets.show(item)
      #expect(workspace.secrets.shown != nil)
      try await eventually("hidden") {
        NotificationCenter.default.post(name: name, object: nil)
        return workspace.secrets.shown == nil
      }
      await workspace.close()
    }
  #endif

  /// "Available offline" is off for every item, and what is kept is closed.
  @Test func offlineOnlyWhatWasKept() async throws {
    let (_, workspace) = try await open()
    let desk = try #require(workspace.secrets)
    let item = try #require(desk.item("itm_1"))
    try await desk.keep("itm_1")
    try await eventually("kept") { desk.content.kept == ["itm_1"] }
    let kept = try #require(try await workspace.store.kept("itm_1"))
    #expect(!String(decoding: try JSONEncoder().encode(kept), as: UTF8.self).contains(madeUpSecret))
    await daemon.turn { $0.unreachable = .noInternet }
    await daemon.cut()
    try await eventually("no link") { !workspace.link.isLive }
    try await desk.show(item)
    #expect(desk.shown?.text("password") == madeUpSecret)
    try await desk.dropKept("itm_1")
    await #expect(throws: VaultProblem.needsLink) { try await desk.show(item) }
    await workspace.close()
  }

  @Test func aRemovedItemLeavesNothingHere() async throws {
    let (_, workspace) = try await open()
    let desk = try #require(workspace.secrets)
    try await desk.keep("itm_1")
    await daemon.backUp(at: [2_000, 1_000], goBy: 9_000)
    let title = desk.item("itm_1")?.title
    try await desk.remove("itm_1")
    try await eventually("gone") { desk.item("itm_1") == nil }
    // It is said which backups still hold it, until the owner has read it.
    #expect(desk.stillInBackups?.title == title)
    #expect(desk.stillInBackups?.backups == VaultInBackups(sets: [2_000, 1_000], goBy: 9_000))
    desk.backupsAreRead()
    #expect(desk.stillInBackups == nil)
    #expect(try await workspace.store.kept("itm_1") == nil)
    #expect(await daemon.vaultItems.isEmpty)
    await workspace.close()
  }

  /// `form.never_a_message`: what is typed goes the one way, and neither the outbox nor an unsent text has it.
  @Test func whatIsTypedIsNowhereHere() async throws {
    await daemon.add(thread: plainThread())
    let (_, workspace) = try await open()
    let desk = try #require(workspace.secrets)
    let chip = try await desk.save(
      VaultGivenItem(
        kind: .login, site: "https://shop.example",
        fields: [VaultGivenField(name: "password", value: "Trout77!x")], space: "personal"))
    #expect(chip.kind == .login)
    #expect(try await workspace.store.outbox().isEmpty)
    let withIt = await daemon.seen.filter {
      String(decoding: $0.body, as: UTF8.self).contains("Trout77!x")
    }
    #expect(withIt.map(\.path) == ["/secrets/vault"])
    try await desk.say(before: "it is ", secret: "Trout77!x", after: ", yes", in: thread)
    #expect(await daemon.messages.last?.blocks.count == 1)
    try await eventually("the message") {
      try await workspace.texts().contains("it is [vault: Password], yes")
    }
    // Without a connection nothing waits for one.
    await daemon.turn {
      $0.unreachable = .noInternet
      $0.cut()
    }
    try await eventually("it is cut") { !workspace.link.isLive }
    await #expect(throws: VaultProblem.needsLink) {
      try await desk.say(before: "it is ", secret: "Trout77!x", after: "", in: thread)
    }
    #expect(try await workspace.store.outbox().isEmpty)
    await workspace.close()
  }

  /// A device that was not let in sees the list and opens nothing.
  @Test func anotherDeviceHasToBeLetIn() async throws {
    let first = try await Device(daemon, id: "dev_1")
    try await daemon.setUpVault(for: "dev_1", vaultPub: first.vault.vaultKey(first.keys))
    try await daemon.keep(login(), madeUpLogin)
    let second = try await Device(daemon, id: "dev_2")
    let workspace = try await second.open()
    try await eventually("the list") { workspace.secrets.item("itm_1") != nil }
    let item = try #require(workspace.secrets.item("itm_1"))
    await #expect(throws: VaultProblem.cannotOpen) { try await workspace.secrets.show(item) }
    #expect(prompts(second).isEmpty)
    await workspace.close()
  }
}

extension Workspace {
  /// Something small that the owner signs.
  fileprivate func resumeForTest() async throws -> OwnerSigned {
    try await sign(
      .limit(
        OwnerLimit(
          expiresAt: 0, epoch: 0, deviceId: "", nonce: "", limit: "day", ceilingMicro: 1)),
      reason: "Raise a limit")
  }
}

@Suite struct VaultWishTests {
  private func wish(_ choice: VaultChoice, _ change: (inout VaultWish) -> Void = { _ in })
    -> VaultWish
  {
    var wish = VaultWish(choice: choice, places: [shop])
    change(&wish)
    return wish
  }

  /// What the app calls wider is what the Mac asks a signature for.
  @Test func onlyMoreForBotsIsWider() {
    let ask = login()
    #expect(wish(.always).isWider(than: ask) && !wish(.never).isWider(than: ask))
    #expect(!wish(.ask) { $0.places = [] }.isWider(than: ask))
    #expect(wish(.ask).isWider(than: login("i", .never)))

    let one = login("i", .always, everyBot: false, bots: ["mara"])
    let mara: (inout VaultWish) -> Void = { ($0.everyBot, $0.bots) = (false, ["mara"]) }
    #expect(!wish(.always, mara).isWider(than: one))
    #expect(wish(.always).isWider(than: one))
    #expect(
      wish(.always) { ($0.everyBot, $0.bots) = (false, ["mara", "post"]) }.isWider(than: one))
    let other = VaultPlace.site(SitePlace(origin: "https://other.example"))
    #expect(wish(.always) { $0.places.append(other) }.isWider(than: login("i", .always)))
    #expect(!wish(.always, mara).isWider(than: login("i", .always)))
  }

  @Test func aLimitThatGoesOrGrowsIsWider() {
    let old = CardLimit(perPurchase: 100, perMonth: 500, currency: "EUR")
    let item = login("i", .always, limit: old)
    func wider(_ limit: CardLimit?) -> Bool {
      wish(.always) { $0.limit = limit }.isWider(than: item)
    }
    #expect(!wider(old) && !wider(CardLimit(perPurchase: 50, perMonth: 500, currency: "EUR")))
    #expect(wider(nil) && wider(CardLimit(perPurchase: 100, currency: "EUR")))
    #expect(wider(CardLimit(perPurchase: 101, perMonth: 500, currency: "EUR")))
    #expect(wider(CardLimit(perPurchase: 100, perMonth: 500, currency: "KWD")))
  }
}

@Suite struct TimeCodeTests {
  /// The examples of RFC 6238, appendix B.
  @Test(arguments: [
    (59, "94287082"), (1_111_111_109, "07081804"), (1_234_567_890, "89005924"),
    (20_000_000_000, "65353130"),
  ])
  func theExamplesOfTheRFC(_ time: Int, _ digits: String) throws {
    let seed = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
    let code = try #require(TimeCode("otpauth://totp/x?secret=\(seed)&digits=8"))
    #expect(code.digits(at: Date(timeIntervalSince1970: Double(time))) == digits)
    let plain = try #require(TimeCode("gezd gnbv gy3t qojq gezd gnbv gy3t qojq"))
    #expect(plain.digits(at: Date(timeIntervalSince1970: Double(time))) == digits.suffix(6))
  }

  @Test func whatIsNoSeedGivesNoDigits() {
    for text in [
      "", "not a seed!", "otpauth://hotp/x?secret=GEZDGNBV", "otpauth://totp/x?digits=6",
    ] {
      #expect(TimeCode(text) == nil, "\(text)")
    }
  }
}
