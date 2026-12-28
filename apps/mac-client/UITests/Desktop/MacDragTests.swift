import AppKit
import XCTest

/// Rules 39 to 41 of L35, with the pointer.
@MainActor
final class MacDragTests: MacCase {
  private func drag(_ from: String, to: String) throws {
    let target = try see(to)
    try see(from).click(
      forDuration: 0.3, thenDragTo: target, withVelocity: .slow, thenHoldForDuration: 0.5)
  }

  private func isBefore(_ a: String, _ b: String) throws -> Bool {
    let (a, b) = (try see(a).frame, try see(b).frame)
    return (a.minY, a.minX) < (b.minY, b.minX)
  }

  func testABotIsDraggedToAnotherPlace() throws {
    try start("scene.quiet", at: "bot.poppy")
    XCTAssertTrue(try isBefore("bot.poppy", "bot.post"))
    let third = try see("bot.post").frame
    try drag("bot.post", to: "bot.poppy")
    try wait("it stands first") { try isBefore("bot.post", "bot.poppy") }
    // Among the others it is no longer pinned.
    try drag("bot.post", to: "bot.fixit")
    try wait("it is one of the others") { try isBefore("bot.mara", "bot.post") }
    // The free place beside the pinned ones says "Pin here" only while a bot is dragged.
    let window = app.windows.firstMatch
    let free = window.coordinate(withNormalizedOffset: .zero).withOffset(
      CGVector(dx: third.midX - window.frame.minX, dy: third.midY - window.frame.minY))
    try see("bot.fixit").coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).click(
      forDuration: 0.3, thenDragTo: free, withVelocity: .slow, thenHoldForDuration: 0.5)
    try wait("it is pinned") {
      let (new, old) = (try see("bot.fixit").frame, try see("bot.poppy").frame)
      return abs(new.minY - old.minY) < 2 && new.minX > old.minX
    }
  }

  /// As the Dock and "Open With" hand files over.
  func testFilesForTheAppStandInAQuickQuestion() async throws {
    try start("scene.mac.work", at: "bot.poppy", "", ["XINU_AROUND": "item"])
    try see("composer.text")
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    let files = ["One.txt", "Two.txt"].map { folder.appending(path: $0) }
    for file in files { try Data("Words".utf8).write(to: file) }
    let place = Bundle.main.bundleURL.deletingLastPathComponent().appending(path: "Xinu Bot.app")
    _ = try await NSWorkspace.shared.open(
      files, withApplicationAt: place, configuration: NSWorkspace.OpenConfiguration())
    try see("quick")
    try see("composer.file.1")
    isGone("composer.file.2")
  }
}
