import XCTest

/// The vault with an invented daemon: a value that is shown and goes again, a choice that waits for the owner, and what
/// is typed under the lock.
final class VaultUITests: DemoCase {
  private static let shop = "vault.item.itm_01JZ0000000000000000000001"
  private static let cinema = "vault.item.itm_01JZ0000000000000000000002"

  private func vault(_ more: [String: String] = [:]) {
    start("talks", ["XINU_OPEN": "vault"].merging(more) { $1 })
    see(Self.shop)
  }

  private func shows(_ id: String, _ words: String, _ line: UInt = #line) {
    let says = NSPredicate(format: "label CONTAINS %@", words)
    let found = expectation(for: says, evaluatedWith: see(id, line))
    XCTAssertEqual(
      XCTWaiter.wait(for: [found], timeout: Self.patience), .completed,
      "\(id) says “\(element(id).label)”", line: line)
  }

  func testAValueIsShownAndGoesWithTheApp() {
    vault()
    tap(Self.shop)
    let faces = fact("faces") ?? 0
    tap("vault.show")
    shows("show.value.password", "Heron#Mast77")
    picture("vault-shown-as-a-picture-sees-it")
    tap("show.hide")
    isGone("show")
    wait(for: "faces", faces + 1)
    tap("vault.show")
    see("show.value.password")
    XCUIDevice.shared.press(.home)
    app.activate()
    see("vault.page")
    isGone("show")
  }

  func testMoreForBotsWaitsForTheOwnerAndLessDoesNot() {
    vault()
    tap(Self.cinema)
    see("vault.choice.1")
    let faces = fact("faces") ?? 0
    tap("vault.choice.0")
    see("vault.choice.allow")
    picture("vault-asks")
    tap("vault.choice.back")
    isGone("vault.choice.allow")
    XCTAssertTrue(element("vault.choice.1").isSelected)
    tap("vault.choice.0")
    tap("vault.choice.allow")
    isGone("vault.choice.allow")
    XCTAssertTrue(element("vault.choice.0").isSelected)
    wait(for: "faces", faces + 1)
    tap("vault.choice.1")
    XCTAssertTrue(element("vault.choice.1").isSelected)
    stays("faces", faces + 1)
    XCTAssertFalse(element("vault.choice.problem").exists)
  }

  func testWhatIsTypedUnderTheLockIsNoMessage() {
    start("talks")
    open("poppy")
    let messages = fact("messages") ?? 0
    write("the gate code is ")
    tap("composer.add")
    let lock = app.buttons["Something secret"]
    XCTAssertTrue(comes(lock))
    lock.tap()
    let secret = see("composer.secret")
    see("vault.not_yet")
    secret.typeText("4417-heron")
    // One button sends, so that nobody wonders what goes out.
    XCTAssertTrue(element("composer.secret.send").exists)
    XCTAssertFalse(element("composer.send").exists)
    picture("vault-lock")
    tap("composer.secret.send")
    isGone("composer.secret")
    seeText("the gate code is")
    wait(for: "messages", messages + 1)
    let shown = app.descendants(matching: .any)
      .matching(NSPredicate(format: "label CONTAINS '4417-heron' OR value CONTAINS '4417-heron'"))
    XCTAssertEqual(shown.count, 0)
  }

  func testSomethingIsPutIn() {
    vault()
    see("vault.not_yet")
    tap("vault.add")
    tap("vault.kind.login")
    let title = see("vault.new.title")
    title.tap()
    title.typeText("Garden")
    see("vault.not_yet")
    let word = see("vault.new.password")
    word.tap()
    word.typeText("quill-otter-9")
    picture("vault-new")
    app.swipeUp()
    tap("vault.new.save")
    see("vault.page")
    seeText("Garden")
    XCTAssertTrue(see("vault.choice.1").isSelected)
  }

  /// After a restore: what was on "Always" goes on again, another device is let in, and the vault gets a key that the lost
  /// one never had. Each is one face.
  func testAfterARestoreTheVaultIsTheOwnersAgain() {
    start("talks", trouble: "restored", ["XINU_OPEN": "vault"])
    let faces = fact("faces") ?? 0
    tap("vault.call.turn_on")
    see("turn_on.itm_01JZ0000000000000000000001")
    picture("vault-turn-on")
    tap("turn_on.allow")
    isGone("vault.calls.turn_on")
    wait(for: "faces", faces + 1)

    tap("vault.call.asks.dev_2")
    seeText("Old iPhone")
    picture("vault-openers")
    tap("openers.let_in.dev_2")
    isGone("openers.let_in.dev_2")
    wait(for: "faces", faces + 2)
    tap("openers.change")
    isGone("openers.dev_3")
    wait(for: "faces", faces + 3)
    XCTAssertFalse(element("openers.problem").exists)
    picture("vault-openers-after")
  }

  /// Rule 35: the owner's words lock one file, one face opens the vault for it, and the system asks where it goes.
  func testTheVaultGoesIntoOneLockedFile() {
    start("talks", ["XINU_OPEN": "vault.copy"])
    let faces = fact("faces") ?? 0
    for id in ["copy.passphrase", "copy.the same again"] {
      let words = see(id)
      words.tap()
      words.typeText("four plain words here")
    }
    picture("vault-copy")
    tap("copy.make")
    let save = app.buttons["Save"].firstMatch
    let isAsked = comes(save)
    // Whether the file was not made, or the system did not ask, can only be seen on the screen.
    if !isAsked { print(app.debugDescription) }
    XCTAssertTrue(isAsked, "the system does not ask where the file goes")
    picture("vault-copy-place")
    wait(for: "faces", faces + 1)
    save.tap()
    seeText("things in it")
    picture("vault-copy-saved")
    tap("copy.done")
    isGone("copy.done")
  }
}
