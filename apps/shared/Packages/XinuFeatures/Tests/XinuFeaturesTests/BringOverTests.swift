import Foundation
import Look
import SwiftUI
import Testing
import XinuProtocol
import XinuSync

@testable import XinuCompat
@testable import XinuFeatures

/// L52: a login comes from the app Passwords into the vault, one at a time by the system's picker or several at once.
@MainActor @Suite struct BringOverTests {
  private func list(_ leftOut: Int = 0) -> BroughtList {
    BroughtList(
      PasswordsTransfer.Brought(
        logins: [
          BroughtLogin(
            id: 0, title: "Shop", site: URL(string: "https://shop.example/login"), user: "robin",
            password: "canary-1", seed: "otpauth://totp/code?secret=GEZDGNBV"),
          BroughtLogin(
            id: 1, title: "", site: URL(string: "https://club.example"), user: "",
            password: "canary-2"),
          BroughtLogin(id: 2, title: "Router", site: nil, user: "admin", password: "canary-3"),
        ], leftOut: leftOut))
  }

  @Test func itIsOffUntilItsTrial() { #expect(!BringOver.isOn) }

  /// The picker of the system belongs over the name and the password of a login, and over nothing else.
  @Test func thePickerIsOverALogin() {
    #expect(VaultWords.loginEntry("user") == .username)
    #expect(VaultWords.loginEntry("password") == .password)
    #expect(VaultWords.loginEntry("seed") == nil)
  }

  @Test func onlyWhatIsTickedGoesAndNothingStays() async {
    let list = list()
    #expect(list.ticked == [0, 1, 2])
    list.ticked.remove(1)
    var given: [VaultGivenItem] = []
    await list.save(space: "work") { given.append($0) }
    #expect(given.map(\.title) == ["Shop", "Router"])
    #expect(given.map(\.site) == ["https://shop.example", nil])
    #expect(given[0].fields.map(\.name) == ["user", "password", "seed"])
    #expect(given.allSatisfy { $0.kind == .login && $0.space == "work" })
    #expect(list.items.isEmpty && list.saved == 2)
  }

  @Test func afterAFailureTheRestIsStillThere() async {
    struct Broken: Error {}
    let list = list()
    var tries = 0
    await list.save(space: "work") { _ in
      tries += 1
      if tries == 2 { throw Broken() }
    }
    #expect(tries == 2 && list.saved == 1 && list.problem != nil)
    #expect(list.items.map(\.id) == [1, 2])
    await list.save(space: "work") { _ in }
    #expect(list.saved == 3 && list.problem == nil && list.items.isEmpty)
  }

  /// L84a, rule 9: one that the Mac does not take is named, and the rest goes on.
  @Test func oneThatIsRefusedIsNamedAndTheRestGoesOn() async {
    let list = ofFile()
    let tooLong = ErrorBody(code: .invalidArgument, message: "It is too long.", retryable: false)
    await list.save(space: "work") {
      if $0.title == "Shop" { throw DaemonError.refused(tooLong) }
    }
    #expect(list.saved == 2 && list.refused == ["Shop"] && list.why == "It is too long.")
    #expect(list.isOver && list.items.map(\.name) == ["Shop"])
    #expect(!list.offersToDelete, "it is in the file alone")
  }

  /// What has no field goes along as a note of its own, once, also when the first try ends between the two.
  @Test func aNoteGoesAlongOnce() async {
    struct Broken: Error {}
    let list = ofFile()
    var given: [VaultGivenItem] = []
    await list.save(space: "work") {
      if $0.kind == .note, given.count == 1 { throw Broken() }
      given.append($0)
    }
    #expect(given.map(\.title) == ["Shop"] && list.saved == 0 && list.problem != nil)
    await list.save(space: "work") { given.append($0) }
    #expect(given.map(\.title) == ["Shop", "Shop, note", "Visa", "Wi-Fi at the lake"])
    #expect(given[1].kind == .note && given[1].fields.map(\.value) == ["PIN: 4711"])
    #expect(list.saved == 3 && list.offersToDelete)
  }

  @Test func theFileGoesOnlyWhenTheOwnerSaysSo() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    let url = folder.appending(path: "export.csv")
    try Data("made up".utf8).write(to: url)
    let list = ofFile(url)
    await list.deleteFile()
    #expect(FileManager.default.fileExists(atPath: url.path), "nothing is in the vault yet")
    await list.save(space: "work") { _ in }
    #expect(FileManager.default.fileExists(atPath: url.path))
    await list.deleteFile()
    #expect(!FileManager.default.fileExists(atPath: url.path) && list.file?.fate == .isGone)
    let again = ofFile(url)
    await again.save(space: "work") { _ in }
    await again.deleteFile()
    #expect(again.file?.fate == .stays)
  }

  /// Closing the list ends it: what was sent is kept, and the rest is forgotten (rule 16).
  @Test func closingItEndsIt() async {
    let list = ofFile()
    var given = 0
    await list.save(space: "work") { _ in
      given += 1
      list.forget()
    }
    #expect(given == 1 && list.items.isEmpty)
  }

  private func ofFile(
    _ url: URL = URL(filePath: "/tmp-example/export.csv"), leftOut: Int = 0
  ) -> BroughtList {
    let items = [
      BroughtItem(
        id: 0, kind: .login, title: "Shop", site: "https://shop.example",
        values: [("user", "robin"), ("password", "canary-1"), ("seed", "")], note: "PIN: 4711"),
      BroughtItem(
        id: 1, kind: .card, title: "Visa", site: nil,
        values: [("number", "4111111111111111"), ("expiry", "04/31")], note: nil),
      BroughtItem(
        id: 2, kind: .note, title: "Wi-Fi at the lake", site: nil,
        values: [("text", "canary-3")], note: nil),
    ]
    return BroughtList(LoginsFile.Contents(items: items, leftOut: leftOut), from: url)
  }

  nonisolated private static let sizes: [DynamicTypeSize] =
    Size.target == Size.touch ? [.large, .accessibility5] : [.large]

  @Test(arguments: Self.sizes) func pictures(size: DynamicTypeSize) async {
    func expectAlike(_ name: String, _ list: BroughtList) {
      let view = VStack(alignment: .leading, spacing: 0) {
        BringOverView(list: list, space: .constant("personal"))
        BringOverFoot(list: list, save: {}, close: {})
      }
      .padding(Space.page)
      // Until it is over it has the picker of the space, which the system draws only in a window.
      let problems = LookPicture.check(
        view, "vault-bring-\(name)-\(size == .large ? "usual" : "largest")", size: size,
        hasField: !list.isOver)
      #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
    }
    expectAlike("ask", list(2))
    let done = list()
    await done.save(space: "personal") { _ in }
    expectAlike("kept", done)
    expectAlike("file-ask", ofFile(leftOut: 2))
    let read = ofFile(leftOut: 2)
    await read.save(space: "personal") { _ in }
    expectAlike("file-kept", read)
    let some = ofFile()
    let tooLong = ErrorBody(
      code: .invalidArgument, message: "One thing in the vault can have at most 64 KB.",
      retryable: false)
    await some.save(space: "personal") {
      if $0.kind == .card { throw DaemonError.refused(tooLong) }
    }
    expectAlike("file-some", some)
    let row = OtherManagerRow(
      isReading: false, problem: LoginsFile.words(LoginsFile.Refusal.unknown)
    ) {}
    let problems = LookPicture.check(
      row, "vault-file-row-\(size == .large ? "usual" : "largest")", size: size)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }
}
