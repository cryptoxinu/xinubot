import CoreGraphics
import Foundation
import ImageIO
import SwiftUI
import Testing
import UniformTypeIdentifiers
import XinuCards
import XinuProtocol
import XinuSync

@testable import Look
@testable import XinuCardsTesting
@testable import XinuFeatures

/// Every state of the pages of routines and of tasks, in light and dark, at the usual and at the largest letters
/// (L25, table B).
@MainActor @Suite struct WorkViewStateTests {
  private enum Answer { case samples, nothing, none }

  private func answering(_ answer: Answer) throws -> HarnessHost {
    let host = HarnessHost()
    guard answer != .none else { return host }
    let isEmpty = answer == .nothing
    host.answers["/automations"] = try JSONEncoder().encode(
      isEmpty ? AutomationsAnswer(automations: []) : Samples.routines())
    for state in TaskBoardModel.states {
      host.answers[ReadPath.path("/tasks", ["state": state.rawValue])] = try JSONEncoder().encode(
        TasksPage(tasks: isEmpty ? [] : Samples.board().filter { $0.state == state }))
    }
    return host
  }
  private func shown(on host: HarnessHost) -> Stage {
    Stage(host: host, catalog: Catalog(registrations))
  }

  @Test func theListOfRoutines() async throws {
    let host = try answering(.samples)
    let model = RoutinesModel(bot: nil, stage: shown(on: host))
    await model.load()
    try #require(model.routines.count == 8)
    try pictures("routines", RoutinesPage(model))
    host.link = .hostSilent(Date(timeIntervalSince1970: 1_800_000_000))
    try pictures("routines-offline", RoutinesPage(model))
  }

  @Test func aListWithNothingAndOneThatCouldNotBeRead() async throws {
    let empty = RoutinesModel(bot: nil, stage: shown(on: try answering(.nothing)))
    await empty.load()
    try #require(empty.isLoaded && empty.routines.isEmpty)
    try pictures("routines-empty", RoutinesPage(empty))
    let failed = RoutinesModel(bot: nil, stage: shown(on: try answering(.none)))
    await failed.load()
    try #require(failed.problem != nil && !failed.isLoaded)
    try pictures("routines-failed", RoutinesPage(failed))
  }

  @Test func oneRoutineAsASentence() async throws {
    let host = try answering(.samples)
    let model = RoutineModel(bot: "poppy", slug: "letters", stage: shown(on: host))
    await model.load()
    try #require(model.draft != nil)
    try pictures("routine", RoutinePage(model))
    model.draft?.set(stopsAfter: 10)
    try #require(model.isChanged)
    try pictures("routine-changed", RoutinePage(model))

    var all = Samples.routines()
    all.automations[0].version = 2
    all.automations[0].waiting?.automation["priority"] = .string("low")
    host.answers["/automations"] = try JSONEncoder().encode(all)
    await model.load()
    try #require(model.theirs != nil)
    try pictures("routine-two", RoutinePage(model))
  }

  @Test func oneThatIsHeldForTwoReasons() async throws {
    let model = RoutineModel(bot: "poppy", slug: "rent", stage: shown(on: try answering(.samples)))
    await model.load()
    try #require(model.view?.reasons.count == 2)
    try pictures("routine-held", RoutinePage(model))
  }

  @Test func theBoard() async throws {
    let host = try answering(.samples)
    let model = TaskBoardModel(bot: nil, stage: shown(on: host))
    await model.load()
    try #require(model.groups.count == 4)
    try pictures("tasks", TaskBoardPage(model))
    host.link = .unreachable
    try pictures("tasks-offline", TaskBoardPage(model))
    let empty = TaskBoardModel(bot: nil, stage: shown(on: try answering(.nothing)))
    await empty.load()
    try #require(empty.isLoaded && empty.groups.isEmpty)
    try pictures("tasks-empty", TaskBoardPage(empty))
    let failed = TaskBoardModel(bot: nil, stage: shown(on: try answering(.none)))
    await failed.load()
    try #require(failed.problem != nil && !failed.isLoaded)
    try pictures("tasks-failed", TaskBoardPage(failed))
  }

  /// The next start of the app, without the Mac: all is there, with its age, and every button rests.
  @Test func whatIsOnlyACopy() async throws {
    let first = try answering(.samples)
    let then = Date(timeIntervalSince1970: 1_800_000_000)
    let before = shown(on: first)
    await RoutineModel(bot: "poppy", slug: "letters", stage: before, now: { then }).load()
    await TaskBoardModel(bot: nil, stage: before, now: { then }).load()
    let host = try answering(.none)
    (host.lists, host.link) = (first.lists, .hostSilent(then))
    let stage = shown(on: host)
    let list = RoutinesModel(bot: nil, stage: stage)
    await list.load()
    try #require(list.isLoaded && !list.canAct)
    try pictures("routines-copy", RoutinesPage(list))
    let one = RoutineModel(bot: "poppy", slug: "letters", stage: stage)
    await one.load()
    try #require(one.draft != nil)
    try pictures("routine-copy", RoutinePage(one))
    let board = TaskBoardModel(bot: nil, stage: stage)
    await board.load()
    try #require(board.isLoaded && !board.canStop)
    try pictures("tasks-copy", TaskBoardPage(board))
  }

  /// The newest could not be read, so the change waits here.
  @Test func oneThatWasNotSaved() async throws {
    let host = try answering(.samples)
    let model = RoutineModel(bot: "poppy", slug: "letters", stage: shown(on: host))
    await model.load()
    model.draft?.set(stopsAfter: 10)
    host.answers["/automations"] = nil
    await model.save()
    try #require(model.problem?.words == RoutineModel.notRead && host.tries == 0)
    try pictures("routine-not-saved", RoutinePage(model))
  }

  private static let faces = [
    BotFace(slug: "poppy", name: "Poppy", shape: .egg, colour: .tomato),
    BotFace(slug: "atlas", name: "Atlas"),
  ]

  private func pictures(_ name: String, _ page: some View) throws {
    let phone = Size.target == Size.touch
    for isLargest in phone ? [false, true] : [false] {
      let width: CGFloat = phone ? (isLargest ? 320 : 393) : Size.Mac.page
      let height: CGFloat = phone ? (isLargest ? 1500 : 852) : Size.Mac.window.height
      for scheme in [ColorScheme.light, .dark] {
        let shown =
          page
          .frame(width: width, height: height)
          .environment(\.botFaces, Self.faces)
          .environment(\.avatarsHoldStill, true).environment(\.glassIsSolid, true)
          .environment(\.colorScheme, scheme).environment(\.locale, Locale(identifier: "en_GB"))
          .environment(\.timeZone, .gmt)
          .dynamicTypeSize(isLargest ? .accessibility5 : .large)
        let image = try #require(WindowPicture.take(shown, scheme))
        #expect(image.width == Int(width) && image.height == Int(height))
        // The header alone is no picture of the page.
        let top: CGFloat = isLargest ? 200 : 100
        let content = try #require(
          image.cropping(to: CGRect(x: 0, y: top, width: width, height: height - top)))
        #expect(!CardHarness.isOneColour(content), "\(name) is blank")
        let file =
          "\(phone ? "phone" : "mac")-\(isLargest ? "largest" : "usual")-\(scheme == .dark ? "dark" : "light").png"
        Testing.Attachment.record(image, named: "\(name)-\(file)", as: .png)
        try save(image, page: name, file: file)
      }
    }
  }

  private func save(_ image: CGImage, page: String, file: String) throws {
    guard let shelf = LookPicture.Shelf.asked else { return }
    let folder = shelf.folder.appending(path: "screen/XinuFeatures/\(page)")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let destination = try #require(
      CGImageDestinationCreateWithURL(
        folder.appending(path: file) as CFURL, UTType.png.identifier as CFString, 1, nil))
    CGImageDestinationAddImage(destination, image, nil)
    try #require(CGImageDestinationFinalize(destination))
  }
}
