import Foundation
import Testing
import XinuDemo
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// Rule 42 of L35: the item in the menu bar and the quick question cost nothing while nobody touches them. What they use
/// is measured with `Tools/measure.sh`, with `XINU_AROUND=item,quick` for both.
@MainActor @Suite struct MeasureTests {
  /// Each wait stands here with its reason, so that a new one is noticed.
  private static let known = [
    // Once, until the next offer to undo is over. The page stands in the window.
    "LogPage.swift": 1,
    // Once, after a bot was called by its name: so long its list may take to come. It ends with the list.
    "MacAround.swift": 1,
    // Once, when an answer was read to its end.
    "QuickAskView.swift": 1,
    // Once, after the last letter of what is looked for.
    "TalkFind.swift": 1,
  ]

  @Test func nothingOutsideTheWindowSetsATimer() throws {
    let apps = URL(filePath: #filePath).appending(path: "../../../../../..").standardized
    let folders = [
      "mac-client/MenuBar", "mac-client/QuickAsk", "mac-client/App/Windows",
      "shared/Packages/XinuFeatures/Sources/Mac",
    ].map { apps.appending(path: $0) }
    var files = 0
    for folder in folders {
      let all = try FileManager.default.contentsOfDirectory(
        at: folder, includingPropertiesForKeys: nil)
      for file in all where file.pathExtension == "swift" {
        files += 1
        let words = try String(contentsOf: file, encoding: .utf8)
        for timer in ["Timer", "TimelineView", "asyncAfter", ".repeatForever"] {
          #expect(!words.contains(timer), "\(file.lastPathComponent): \(timer)")
        }
        let waits = words.components(separatedBy: ".sleep(").count - 1
        #expect(waits == Self.known[file.lastPathComponent] ?? 0, "\(file.lastPathComponent)")
      }
    }
    #expect(files > 12, "the folders are where they were")
  }

  /// Everything comes from what this Mac holds.
  @Test func theyAskTheMacForNothing() async throws {
    let (demo, workspace) = try await open(.scene("quiet"))
    let around = MacAround(
      client: demo.client, desk: Desk(),
      options: MacOptions(
        defaults: nil, login: LoginWay(state: { .off }, turn: { _ in }, showSettings: {})))
    var (last, same) = (-1, 0)
    try await eventually("the app itself has read all it needs") {
      let count = await demo.daemon.seen.count
      (last, same) = (count, count == last ? same + 1 : 0)
      return same > 40
    }
    let before = await demo.daemon.seen.count
    around.turn(to: .open(workspace))
    try await eventually("the list is there") { around.open?.isKnown == true }
    #expect(await around.ask())
    #expect(around.open?.quick.composer != nil)
    #expect(await demo.daemon.seen.count == before)
  }
}
