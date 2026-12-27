import CoreGraphics
import Foundation
import ImageIO
import SwiftUI
import Testing
import UniformTypeIdentifiers
import XinuCards
import XinuDemo
import XinuProtocol
import XinuStore
import XinuSync

@testable import Look
@testable import XinuCardsTesting
@testable import XinuFeatures

/// The page in a window, including the system search field and the menus for scope and files.
@MainActor @Suite struct LibraryPictures {
  private let timetable =
    "North Coast rail timetable and replacement bus stops — September (revision 3).pdf"

  @Test(arguments: [DynamicTypeSize.large, .accessibility1, .accessibility5])
  func fileKeepsTheSearchTermAndRevision(size: DynamicTypeSize) {
    let stage = Stage(host: HarnessHost(), catalog: Catalog(registrations))
    let file = ShownFile(name: timetable, blob: String(repeating: "a", count: 64), size: 484_352)
    let result = LibraryFileView(file: file, stage: stage).padding(.horizontal, Space.l)
    let found = AddedHyphens.look(
      at: result, width: size.isAccessibilitySize ? 320 : 393, size: size)
    #expect(found.texts >= 3, "The file tile, title and facts must all be drawn.")
    #expect(found.cut == 0)
  }

  @Test func aSpaceAndItsBots() async throws {
    let (demo, workspace) = try await open(.empty)
    defer { withExtendedLifetime(demo) {} }
    let roster = RosterModel(workspace: workspace)
    var content = RosterContent()
    content.bots = [
      BotRecord(slug: "atlas", name: "Atlas", state: .active, primary: true, spaces: ["work"]),
      BotRecord(
        slug: "fern", name: "Fern", state: .active, primary: false, spaces: ["work", "personal"]),
    ]
    roster.take(content)
    let stage = Stage(host: workspace, catalog: Catalog(registrations))
    let host = LibraryFixture()
    let model = LibraryModel(host: host)
    let space = LibrarySearch(.space("work", bots: ["atlas", "fern"]))
    let search = LibrarySearch(.bot("atlas"), words: "timetable")
    let file = LibraryFile(
      blob: String(repeating: "a", count: 64),
      name: timetable,
      mediaType: "application/pdf", size: 484_352, threadId: "thr_coast", bot: "atlas",
      space: "work", createdAt: 1_795_000_000_000)
    let task = TaskRecord(
      id: "tsk_coast", space: "work", title: "Compare the two morning trains",
      body: ["text": .string("Find a train that arrives by noon.")], state: .claimed,
      origin: .agent, mode: .readOnly, fromBot: "fern", toBot: "atlas", createdAt: file.createdAt)
    host.entries = ["spaces/work/notes/Station-meeting-point.md"]
    host.taught["atlas"] = [
      TaskRow(
        name: "fares", title: "Watch ticket prices", when: "Each morning",
        line: "Tell me when a fare drops", used: 3, madeBy: .owner, space: "work")
    ]
    for question in [space, search] {
      try host.answer(question.files(after: nil), LibraryFilesPage(files: [file]))
      try host.answer(question.tasks(after: nil), TasksPage(tasks: [task]))
    }

    await model.read(space)
    try #require(model.notes.map(\.title) == ["Station meeting point"])
    try #require(model.abilities.map(\.id) == ["atlas/fares"])
    try #require(model.tasks.map(\.id) == [task.id])
    try #require(model.files.map(\.record) == [file])
    try pictures("space", model, roster, stage)

    await model.read(search)
    try #require(model.tasks.isEmpty && model.notes.isEmpty && model.abilities.isEmpty)
    try #require(model.files.map(\.file.name) == [file.name])
    try pictures("search", model, roster, stage)
    if Size.target == Size.touch {
      try pictures("search", model, roster, stage, largest: true)
    }

    await model.read(LibrarySearch(.bot("atlas"), words: "ferry"))
    try #require(model.isEmpty)
    try pictures("no-match", model, roster, stage)

    await model.read(LibrarySearch(.space("personal", bots: ["fern"])))
    try #require(model.isEmpty)
    try pictures("empty", model, roster, stage)
  }

  private func pictures(
    _ name: String, _ model: LibraryModel, _ roster: RosterModel, _ stage: Stage,
    largest: Bool = false
  ) throws {
    try #require(roster.workspace.link.isLive)
    try #require(model.reading.isEmpty && model.problems.isEmpty)
    let search = try #require(model.search)
    let phone = Size.target == Size.touch
    let width: CGFloat = phone ? (largest ? 320 : 393) : Size.Mac.page
    // Leave room for the full filename and the source below it at the narrowest width.
    let height: CGFloat = phone ? (largest ? 1500 : 852) : Size.Mac.window.height
    for scheme in [ColorScheme.light, .dark] {
      let page = LibraryPage(pictureOf: model, roster: roster, stage: stage)
        .frame(width: width, height: height)
        .environment(\.avatarsHoldStill, true).environment(\.glassIsSolid, true)
        .environment(\.colorScheme, scheme).environment(\.locale, Locale(identifier: "en_GB"))
        .environment(\.timeZone, .gmt).dynamicTypeSize(largest ? .accessibility5 : .large)
      let image = try #require(WindowPicture.take(page, scheme))
      // Dismissing a picture window must not clear the model used by the next one.
      try #require(model.search == search)
      #expect(image.width == Int(width))
      #expect(image.height == Int(height))
      // The header and search field alone must not count as a picture of the results.
      let top: CGFloat = largest ? 360 : 200
      let results = try #require(
        image.cropping(to: CGRect(x: 0, y: top, width: width, height: height - top)))
      #expect(!CardHarness.isOneColour(results))
      let device = phone ? "phone" : "mac"
      let file =
        "\(device)-\(largest ? "largest" : "usual")-\(scheme == .dark ? "dark" : "light").png"
      Testing.Attachment.record(image, named: "library-\(name)-\(file)", as: .png)
      try save(image, page: "library-\(name)", file: file)
    }
  }

  /// Shared jobs gather the screen folder directly. The result bundle keeps the same pictures.
  private func save(_ image: CGImage, page: String, file: String) throws {
    guard let shelf = LookPicture.Shelf.asked else { return }
    let folder = shelf.folder.appending(path: "screen/XinuFeatures/\(page)")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let url = folder.appending(path: file)
    let destination = try #require(
      CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil))
    CGImageDestinationAddImage(destination, image, nil)
    try #require(CGImageDestinationFinalize(destination))
  }
}
