import CryptoKit
import Foundation
import Testing
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuSigning
import XinuVaultBox

@testable import XinuSync

/// Who opens the vault, as a device sees it and changes it (R-314). Every value in it is made up.
@MainActor @Suite struct VaultKeysTests {
  let daemon = FakeDaemon()

  /// The first device, with a vault that it opens and the logins in it.
  private func first(_ items: [VaultItem] = [login()]) async throws -> (Device, Workspace) {
    let device = try await Device(daemon, id: "dev_1", clock: StoppedClock())
    try await daemon.setUpVault(for: "dev_1", vaultPub: device.vault.vaultKey(device.keys))
    for item in items { try await daemon.keep(item, madeUpLogin) }
    let workspace = try await device.open()
    try await eventually("the list") { workspace.secrets.content.items.count == items.count }
    return (device, workspace)
  }
  private func second(
    _ id: DeviceId = "dev_2", setsUp: Bool = true, finds isClosed: Bool = false
  ) async throws -> (Device, Workspace) {
    let device = try await Device(daemon, id: id, clock: StoppedClock(), setsUpVault: setsUp)
    let workspace = try await device.open()
    // Where nothing opens the vault any more there is nobody to ask.
    try await eventually("it knows") {
      let hasAsked = await daemon.room.asks[id] != nil
      return isClosed ? workspace.secrets.content.isClosed : hasAsked
    }
    return (device, workspace)
  }
  private func prompts(_ device: Device) -> [String] { device.vault.state.withLock { $0.prompts } }
  private func posted(_ path: String) async -> Int { await daemon.seen.count { $0.path == path } }
  private func opens(_ workspace: Workspace, _ id: ItemId = "itm_1") async throws -> Bool {
    workspace.secrets.refresh()
    try await eventually("the list") { workspace.secrets.content.opens }
    let item = try #require(workspace.secrets.item(id))
    try await workspace.secrets.show(item)
    return workspace.secrets.shown?.text("password") == madeUpSecret
  }

  // MARK: What only another device sees

  /// The list says how many, and one signature shows just those (R-691).
  @Test func whatNoDeviceSeesIsShownWithOneSignature() async throws {
    let (device, workspace) = try await first()
    let desk: VaultDesk = workspace.secrets
    #expect(desk.content.elsewhere == 0 && desk.content.unseen == nil)
    await daemon.turn {
      $0.room.elsewhere = [login("itm_8")]
      $0.room.unseen = [login("itm_9")]
    }
    desk.refresh()
    try await eventually("it is counted") { desk.content.unseen?.items == 1 }
    #expect(desk.content.elsewhere == 1 && desk.content.items.map(\.id) == ["itm_1"])

    let counted = try #require(desk.content.unseen)
    await daemon.turn { $0.room.unseen.append(login("itm_10")) }
    await #expect(throws: VaultProblem.changed) { try await desk.show(counted, reason: "Show it") }
    #expect(desk.content.items.count == 1, "one that the owner did not count stays hidden")
    desk.refresh()
    try await eventually("it is counted again") { desk.content.unseen?.items == 2 }
    try await desk.show(try #require(desk.content.unseen), reason: "Show them")
    #expect(prompts(device) == ["Show it", "Show them"])
    // The new list comes by way of the store, so a moment after the answer.
    try await eventually("they are in the list") {
      desk.content.unseen == nil && desk.content.items.count == 3
    }
  }

  @Test func whatAnotherDeviceShowsIsSavedAllTheSame() async throws {
    let (_, workspace) = try await first()
    await daemon.turn { $0.room.hidesSaved = true }
    let given = VaultGivenItem(
      kind: .login, site: "https://shop.example",
      fields: [VaultGivenField(name: "password", value: "Trout77!x")], space: "personal")
    let elsewhere = try await workspace.secrets.add(given) { _ in "Again" }
    #expect(elsewhere == VaultTypedIn(chip: nil, isUnseen: false))
    // The other device is gone, so nobody can be sent there.
    await daemon.turn { $0.room.losesSaved = true }
    let unseen = try await workspace.secrets.add(given) { _ in "Again" }
    #expect(unseen == VaultTypedIn(chip: nil, isUnseen: true))
  }

  /// What a device left that was never the owner's goes without a signature, and only what was counted (R-691).
  @Test func whatAStrangerLeftIsThrownAwayUnseen() async throws {
    let (device, workspace) = try await first()
    let desk: VaultDesk = workspace.secrets
    await daemon.turn {
      $0.room.unseen = [login("itm_8")]
      $0.room.notYours = [login("itm_9")]
    }
    desk.refresh()
    try await eventually("it is counted") { desk.content.notYours?.items == 1 }
    let counted = try #require(desk.content.notYours)
    await daemon.turn { $0.room.notYours.append(login("itm_10")) }
    await #expect(throws: VaultProblem.changed) { try await desk.throwAway(counted) }
    desk.refresh()
    try await eventually("it is counted again") { desk.content.notYours?.items == 2 }
    try await desk.throwAway(try #require(desk.content.notYours))
    try await eventually("they are gone") { desk.content.notYours == nil }
    #expect(desk.content.unseen?.items == 1)
    #expect(desk.content.items.map(\.id) == ["itm_1"] && prompts(device).isEmpty)
  }

  // MARK: Another device

  /// A device asks by itself, and one Face ID on a device that opens the vault lets it in.
  @Test func aNewDeviceAsksAndIsLetIn() async throws {
    let (device, one) = try await first()
    try await one.secrets.readDevices()
    let (other, two) = try await second()
    #expect(prompts(other).isEmpty && !two.secrets.content.opens)
    // Nobody reads the list again by hand, here or there.
    try await eventually("it is said here") { one.secrets.content.asks == ["dev_2"] }
    try await one.secrets.letIn("dev_2", reason: "Let the Mac open the vault")
    #expect(prompts(device) == ["Let the Mac open the vault"])
    try await eventually("nobody asks any more") { one.secrets.content.asks.isEmpty }
    try await eventually("it is let in there too") { two.secrets.content.opens }
    try await eventually("and seen here") {
      one.secrets.devices.first { $0.id == "dev_2" }?.opensVault == true
    }
    #expect(try await opens(two))
    // It has asked once, and not with each reading of the list.
    #expect(await posted("/vault/ask") == 1)
    await one.close()
    await two.close()
  }

  /// The daemon names a device of its own beside those that Xinu Host has checked. Nobody closes the key for it.
  @Test func onlyWhomTheMacNamesIsLetIn() async throws {
    let (device, one) = try await first()
    await #expect(throws: VaultProblem.changed) {
      try await one.secrets.letIn("dev_9", reason: "Let it in")
    }
    // The same words, signed by another key.
    let real = await daemon.room.signer
    await daemon.turn {
      $0.room.asks["dev_9"] = $0.room.hostPub
      $0.room.signer = P256.Signing.PrivateKey()
    }
    await #expect(throws: VaultProblem.notTheMac) {
      try await one.secrets.letIn("dev_9", reason: "Let it in")
    }
    // An answer from earlier.
    await daemon.turn {
      $0.room.signer = real
      $0.room.replayed = try? $0.room.said("earlier")
    }
    await #expect(throws: VaultProblem.notTheMac) {
      try await one.secrets.letIn("dev_9", reason: "Let it in")
    }
    #expect(prompts(device).isEmpty)
    #expect(await posted("/vault/device") == 0)
    await one.close()
  }

  /// "Always" gives the Mac a key, so it goes to the key that Xinu Host has signed and to no other.
  @Test func alwaysGoesToTheMacThatWasPaired() async throws {
    let (device, one) = try await first()
    await daemon.turn { $0.room.signer = P256.Signing.PrivateKey() }
    let item = try #require(one.secrets.item("itm_1"))
    var wish = VaultWish(of: item)
    wish.choice = .always
    await #expect(throws: VaultProblem.notTheMac) {
      try await one.secrets.choose(wish, for: item, reason: "Always")
    }
    #expect(prompts(device).isEmpty)
    #expect(await daemon.openToTheMac.isEmpty)
    await one.close()
  }

  // MARK: Another key

  /// `revoke.wrap_gone` at the device: the old key opens nothing, and whoever was let in before opens all.
  @Test func anotherKeyForTheWholeVault() async throws {
    let (device, one) = try await first([login("itm_1"), login("itm_2"), login("itm_3")])
    let (_, two) = try await second()
    try await one.secrets.letIn("dev_2", reason: "")
    await daemon.makePaper()
    // Someone wrote a holder into the database whom nobody let in.
    let stranger = P256.KeyAgreement.PrivateKey()
    await daemon.turn {
      $0.room.wraps["dev_9"] = OwnerKeyWrap(
        deviceId: "dev_9", vaultPub: base64url(stranger.publicKey.x963Representation),
        wrap: $0.room.wraps["dev_2"]!.wrap, proof: $0.room.wraps["dev_2"]!.proof)
    }
    let before = await daemon.vaultOwner
    let asked = prompts(device).count
    try await one.secrets.changeKey(reason: "Change the vault's key")
    #expect(prompts(device).count == asked + 1)
    #expect(await daemon.vaultOwner != before)
    #expect(await daemon.vaultHolders == ["dev_1", "dev_2", "recovery"])
    #expect(try await daemon.opensWithPaper())
    for id in ["itm_1", "itm_2", "itm_3"] {
      #expect(try await opens(one, id))
      #expect(try await opens(two, id))
    }
    await one.close()
    await two.close()
  }

  /// A lost device goes first, and then the vault gets a key that it never had. Who does not sign that has still removed it.
  @Test func aLostDeviceLosesTheKeyToo() async throws {
    let (device, one) = try await first()
    let (_, two) = try await second()
    try await one.secrets.letIn("dev_2", reason: "")
    let before = await daemon.vaultOwner
    device.vault.state.withLock { $0.nextPrompt = .cancel }
    await #expect(throws: WorkspaceError.notSigned) {
      try await one.secrets.lose("dev_2", reason: "Remove the phone")
    }
    #expect(await daemon.vaultOwner == before)
    #expect(await daemon.vaultHolders == ["dev_1"])
    #expect(one.secrets.devices.first { $0.id == "dev_2" }?.openedVault == true)

    try await one.secrets.changeKey(reason: "Change the vault's key")
    #expect(await daemon.vaultOwner != before)
    #expect(one.secrets.devices.first { $0.id == "dev_2" }?.openedVault == nil)
    #expect(try await opens(one))
    await one.close()
    await two.close()
  }

  /// Something came into the vault while the locks were made: they are made again, and nobody is asked twice.
  @Test func aChangeMeanwhileStartsTheLocksAgain() async throws {
    let (device, one) = try await first([login("itm_1"), login("itm_2")])
    await daemon.turn { $0.room.disturb = 2 }
    let before = await daemon.vaultOwner
    try await one.secrets.changeKey(reason: "Change the vault's key")
    #expect(await daemon.vaultOwner != before)
    #expect(prompts(device).count == 1)
    #expect(try await opens(one, "itm_2"))

    // It does not go on for ever, and then the old key still opens all.
    await daemon.turn { $0.room.disturb = 3 }
    let now = await daemon.vaultOwner
    await #expect(throws: VaultProblem.changed) {
      try await one.secrets.changeKey(reason: "Change the vault's key")
    }
    #expect(await daemon.vaultOwner == now)
    #expect(try await opens(one, "itm_1"))
    await one.close()
  }

  /// The data of before an update would not know a new key. Nobody is asked for a face in vain, and afterwards it goes.
  @Test func theKeyWaitsForAnUpdate() async throws {
    let (device, one) = try await first()
    let before = await daemon.vaultOwner
    await daemon.turn { $0.room.isUpdating = true }
    await #expect(throws: VaultProblem.updateFirst) {
      try await one.secrets.changeKey(reason: "Change the vault's key")
    }
    #expect(prompts(device).isEmpty)
    // It began while the face was asked for: that is no change of the vault, so it is not tried again.
    await daemon.turn { $0.room.saysUpdate = false }
    await #expect(throws: VaultProblem.updateFirst) {
      try await one.secrets.changeKey(reason: "Change the vault's key")
    }
    #expect(prompts(device).count == 1)
    #expect(await daemon.vaultOwner == before)
    #expect(try await opens(one))

    await daemon.turn { $0.room.isUpdating = false }
    try await one.secrets.changeKey(reason: "Change the vault's key")
    #expect(await daemon.vaultOwner != before)
    #expect(try await opens(one))
    await one.close()
  }

  /// No device opens the vault, and there is no recovery key: from now on this one does.
  @Test func startingOver() async throws {
    let (_, one) = try await first()
    await one.close()
    await daemon.loseEveryKey()
    let (_, two) = try await second(finds: true)
    // It stays a vault that is set up, with all that is in it, and it says what is the matter.
    let item = try #require(two.secrets.item("itm_1"))
    #expect(two.secrets.content.isSetUp && !two.secrets.content.opens)
    await #expect(throws: VaultProblem.closed) { try await two.secrets.show(item) }
    #expect(await posted("/vault/ask") == 0)
    try await two.secrets.startOver(reason: "Start over")
    try await eventually("it opens the vault") {
      two.secrets.content.opens && !two.secrets.content.isClosed
    }
    try await daemon.keep(login("itm_2"), madeUpLogin)
    try await eventually("the new one") { two.secrets.item("itm_2") != nil }
    #expect(try await opens(two, "itm_2"))
    // What was in it stays closed.
    let old = try #require(two.secrets.item("itm_1"))
    await #expect(throws: VaultProblem.broken) { try await two.secrets.show(old) }
    await two.close()
  }

  /// Somebody let this device in while the page still said that nothing opens the vault: it is not started again.
  @Test func whatOpensAgainIsNotStartedAgain() async throws {
    let (_, one) = try await first()
    await one.close()
    let wraps = await daemon.room.wraps
    await daemon.loseEveryKey()
    let (device, two) = try await second(finds: true)
    await daemon.turn { $0.room.wraps = wraps }
    let before = await daemon.vaultOwner
    await #expect(throws: VaultProblem.changed) {
      try await two.secrets.startOver(reason: "Start over")
    }
    #expect(prompts(device).isEmpty)
    #expect(await daemon.vaultOwner == before)
    await two.close()
  }

  /// "Start again" makes a key of the owner too, so it holds to the switch of the set-up like every other way there.
  @Test func startingOverHoldsToTheSwitch() async throws {
    let (_, one) = try await first()
    await one.close()
    await daemon.loseEveryKey()
    let before = await daemon.vaultOwner
    let (device, two) = try await second(setsUp: false, finds: true)
    #expect(!two.secrets.mayBegin)
    await #expect(throws: VaultProblem.notYet) {
      try await two.secrets.startOver(reason: "Start over")
    }
    #expect(prompts(device).isEmpty)
    #expect(await posted("/vault/rekey") == 0)
    #expect(await daemon.vaultOwner == before)
    await two.close()
  }

  /// A vault that nobody has set up is not one that is lost, whatever the switch says.
  @Test(arguments: [true, false]) func whatNeverWasIsNotStartedAgain(setsUp: Bool) async throws {
    let device = try await Device(daemon, id: "dev_1", clock: StoppedClock(), setsUpVault: setsUp)
    await daemon.beginWithNewVault()
    try await daemon.keep(login(), madeUpLogin)
    let one = try await device.open()
    try await eventually("the list") { one.secrets.item("itm_1") != nil }
    #expect(!one.secrets.content.isClosed && !one.secrets.content.isSetUp)
    await #expect(throws: VaultProblem.notYet) {
      try await one.secrets.startOver(reason: "Start over")
    }
    #expect(prompts(device).isEmpty)
    #expect(await posted("/vault/rekey") == 0)
    #expect(await !daemon.isVaultSetUp)
    await one.close()
  }

  // MARK: The recovery key and another Mac

  /// The next Face ID takes along what the recovery key needs, and says so. Nobody is asked for a face of its own.
  @Test func theRecoveryKeyIsLetInWithTheNextFace() async throws {
    let (device, one) = try await first()
    await daemon.makePaper()
    one.secrets.refresh()
    try await eventually("it waits") { one.secrets.content.paper == .waits }
    #expect(try await opens(one))
    #expect(prompts(device) == ["Show Shop This also lets your recovery key open the vault."])
    try await eventually("it opens") { await daemon.vaultHolders == ["dev_1", "recovery"] }
    #expect(try await daemon.opensWithPaper())
    try await eventually("known here") { one.secrets.content.paper == .ready }
    #expect(try await opens(one))
    #expect(prompts(device).last == "Show Shop")
    await one.close()
  }

  @Test func theRecoveryKeyCanBeLetInAtOnce() async throws {
    let (device, one) = try await first()
    await daemon.makePaper()
    try await one.secrets.letPaperIn(reason: "Let the recovery key open your vault")
    #expect(prompts(device) == ["Let the recovery key open your vault"])
    #expect(try await daemon.opensWithPaper())
    try await eventually("known here") { one.secrets.content.paper == .ready }
    await one.close()
  }

  /// `restore.none_always` at the device: nothing is on "Always", the Mac gets the owner's key with the next Face ID, and one
  /// Face ID turns on again what the owner had signed.
  @Test func afterARestoreOneFaceTurnsItOnAgain() async throws {
    let (device, one) = try await first([login("itm_1"), login("itm_2"), login("itm_3")])
    for id in ["itm_1", "itm_2", "itm_3"] {
      let item = try #require(one.secrets.item(id))
      var wish = VaultWish(of: item)
      wish.choice = .always
      try await one.secrets.choose(wish, for: item, reason: "Always")
    }
    let before = prompts(device).count
    await daemon.restoreVault()
    // This one has another name in the list than in its seal, so it needs a look of its own.
    await daemon.turn { $0.room.kept[2].item.title = "Harbour" }
    one.secrets.refresh()
    try await eventually("they are off") {
      one.secrets.content.wereAlways == ["itm_1", "itm_2", "itm_3"]
    }
    #expect(await daemon.openToTheMac.isEmpty)
    let left = try await one.secrets.turnOn(one.secrets.content.items, reason: "Turn on again.")
    #expect(left == ["itm_3"])
    #expect(prompts(device).count == before + 1)
    #expect(prompts(device).last?.hasPrefix("Turn on again. This also gives your Mac") == true)
    #expect(await daemon.openToTheMac == ["itm_1", "itm_2"])
    try await eventually("the rest is said") { one.secrets.content.wereAlways == ["itm_3"] }
    #expect(await daemon.room.hostOwner == daemon.vaultOwner)
    await one.close()
  }

  private func restored(_ ids: [ItemId]) async throws -> (Device, Workspace) {
    let items = ["itm_1", "itm_2", "itm_3"].map { id in
      var item = login(id, ids.contains(id) ? .always : .ask)
      item.lastSigned = VaultSignedScope(places: [shop], everyBot: true, bots: [])
      return item
    }
    let (device, one) = try await first(items)
    await daemon.restoreVault()
    one.secrets.refresh()
    try await eventually("the reminders") { one.secrets.content.wereAlways == ids }
    return (device, one)
  }

  /// The same rows with a different scope, a replacement, or one more checked row.
  @Test(arguments: [["itm_1", "itm_2"], ["itm_1", "itm_3"], ["itm_1", "itm_2", "itm_3"]])
  func turnOnStopsWhenTheReviewChangesDuringApproval(_ refreshed: [ItemId]) async throws {
    let original = ["itm_1", "itm_2"]
    let (device, one) = try await restored(original)
    let desk = try #require(one.secrets)
    let reviewed = original.compactMap(desk.item)
    let (pending, approve) = AsyncStream<Void>.makeStream()
    defer { approve.finish() }
    device.vault.state.withLock { $0.whileAsked = { for await _ in pending {} } }
    let turning = Task { try await desk.turnOn(reviewed, reason: "Turn on again.") }
    try await eventually("the prompt is up") { prompts(device).count == 1 }
    await daemon.turn {
      $0.room.wereAlways = refreshed
      if refreshed == original {
        $0.room.kept[1].item.lastSigned = VaultSignedScope(
          places: [shop], everyBot: false, bots: ["mara"])
      }
    }
    desk.refresh()
    try await eventually("the selection changed under the prompt") {
      desk.content.wereAlways.compactMap(desk.item) != reviewed
    }
    approve.finish()
    await #expect(throws: VaultProblem.changed) { try await turning.value }
    #expect(await daemon.seen.allSatisfy { !$0.path.hasSuffix("/choice") })
    #expect(await daemon.openToTheMac.isEmpty)
    #expect(await daemon.room.wereAlways == refreshed)
    await one.close()
  }

  /// The first choice has taken effect before its answer arrives. The third row was unchecked.
  @Test(arguments: [false, true])
  func turnOnRechecksTheRemainingChoices(changeSecond: Bool) async throws {
    let (device, one) = try await restored(["itm_1", "itm_2", "itm_3"])
    let desk = try #require(one.secrets)
    let reviewed = ["itm_1", "itm_2"].compactMap(desk.item)
    await daemon.turn { $0.holdsAnswer = "/vault/items/itm_1/choice" }
    let turning = Task { try await desk.turnOn(reviewed, reason: "Turn on again.") }
    try await eventually("the first choice took effect") { await daemon.waiting == 1 }
    if changeSecond {
      await daemon.turn { $0.room.wereAlways = ["itm_3"] }
    }
    desk.refresh()
    try await eventually("the first choice reached the list") {
      desk.item("itm_1")?.choice == .always
        && desk.content.wereAlways == (changeSecond ? ["itm_3"] : ["itm_2", "itm_3"])
    }
    await daemon.letGo()
    if changeSecond {
      await #expect(throws: VaultProblem.changed) { try await turning.value }
      #expect(await posted("/vault/items/itm_2/choice") == 0)
      #expect(await daemon.openToTheMac == ["itm_1"])
    } else {
      #expect(try await turning.value.isEmpty)
      #expect(await posted("/vault/items/itm_2/choice") == 1)
      #expect(await daemon.openToTheMac == ["itm_1", "itm_2"])
    }
    #expect(prompts(device).count == 1)
    #expect(await posted("/vault/items/itm_1/choice") == 1)
    #expect(await posted("/vault/items/itm_3/choice") == 0)
    #expect(await daemon.room.wereAlways == ["itm_3"])
    await one.close()
  }

  // MARK: Put back

  /// "Put back" needs no face for ten minutes. After that the device opens the owner's own words.
  @Test func putBackWorksAtAnyTime() async throws {
    let (device, one) = try await first([login("itm_1"), login("itm_2")])
    await daemon.turn {
      $0.room.words = ["itm_1": ["heron pass"], "itm_2": ["the pin is ", "44 71"]]
    }
    let source = VaultWordsQuery(messageId: "msg_1")
    try await one.secrets.putBack("itm_1", of: source, reason: "Put it back")
    #expect(prompts(device).isEmpty)
    await daemon.turn { $0.room.isLate = true }
    try await one.secrets.putBack("itm_2", of: source, reason: "Put it back")
    #expect(prompts(device) == ["Put it back"])
    #expect(
      await daemon.room.putBack == ["itm_1": ["heron pass"], "itm_2": ["the pin is ", "44 71"]])
    #expect(await daemon.vaultItems.isEmpty)
    await one.close()
  }

  /// The daemon writes the same text over the new locks (`rekey.test.ts` has this example too).
  @Test func theDigestIsTheOneOfTheDaemon() {
    let lock = { (item: String, version: Int) in
      VaultNewLock(
        item: item, version: version, from: "old",
        owner: VaultWrap(key: "k\(version)", encapsulated: "e_\(item)", sealed: "s-\(version)"))
    }
    #expect(
      VaultNewLock.digest([lock("itm_a", 1), lock("itm_b", 12)])
        == "6829e08415e361d6466d5940337f89d85a29f230a9d8c1149f981078276ca562")
  }
}
