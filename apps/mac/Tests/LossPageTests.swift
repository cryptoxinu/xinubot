import AppKit
import HelperCore
import Testing
import XinuProtocol

@testable import XinuHost

@Suite("loss-page") @MainActor struct LossPageTests {
  let losses = [
    LossItem(step: 4, kind: "suite", name: "Mail and calendar", where: "the security page"),
    LossItem(
      step: 6, kind: "provider", name: "A **key**\u{202E}\nof [mine](x)", where: "the console"),
    LossItem(step: 9, kind: "device", name: "A phone", where: "pair it again"),
  ]

  /// The page of this build, with nothing in it that only a reader of Markdown would understand.
  @Test func thePageOfThisBuildIsReadWhole() throws {
    let page = try #require(LossPage.read())
    let written = LossPage(page: page, losses: [], day: "25 December 2026").written.string
    #expect(!written.contains("**") && !written.contains("`") && !written.contains("\n#"))
    // A table would come out as one line of bars.
    #expect(!written.contains("|"))
    for words in [
      "If something is lost, and how to leave", "For now: trial data only",
      "What Xinu Bot cannot delete", "1.\tFrom another paired device: remove the lost one",
    ] {
      #expect(written.contains(words), "\(words)")
    }
    // A sentence that the file cuts into lines is one again.
    #expect(
      written.contains("Keep the paper away from the Mac, and not together with the recovery key."))
  }

  @Test func theNamesComeLastInTheirOrderAndAsTheyAre() {
    let page = LossPage(page: "# A\n\nText.", losses: losses, day: "today")
    #expect(page.blocks.prefix(3) == [.title("A"), .text("Text."), .section("The printed list")])
    #expect(
      page.blocks.suffix(3) == [
        .loss(name: "Mail and calendar", place: "the security page"),
        .loss(name: "A **key**of [mine](x)", place: "the console"),
        .loss(name: "A phone", place: "pair it again"),
      ])
    // What somebody else named a thing is never read as a form of the page.
    #expect(page.written.string.contains("☐\tA **key**of [mine](x): the console\n"))
  }

  @Test func aLongNameIsNotCut() {
    let name = "A key of a provider (kept here as provider.\(String(repeating: "a", count: 90)))"
    let one = LossItem(step: 6, kind: "provider", name: name, where: "x")
    #expect(LossPage(page: "", losses: [one], day: "").written.string.contains(name))
  }

  @Test func withNothingConnectedThePageSaysSo() {
    let page = LossPage(page: "", losses: [], day: "today")
    #expect(page.blocks.last == .text("On today nothing was connected and no device was paired."))
  }

  /// The whole page has to lie on the paper: the view is as high as its text.
  @Test func thePaperIsAsLongAsItsText() throws {
    let page = LossPage(
      page: try #require(LossPage.read()), losses: losses, day: "25 December 2026")
    let paper = page.paper(width: 487)
    #expect(paper.frame.width == 487 && paper.frame.height > 1_500)
    #expect(paper.string.contains("A phone: pair it again"))
    if let folder = ProcessInfo.processInfo.environment["XINU_LOSS_PAGE"] {
      try paper.dataWithPDF(inside: paper.bounds)
        .write(to: URL(filePath: folder).appending(path: "loss-page.pdf"))
    }
  }

  @Test func theDayOfTheLastPrintIsKeptAndNothingElse() throws {
    let storage = MemoryStorage()
    var outside = Assembly.Outside(vault: MemoryVault(), storage: storage)
    outside.data = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    (outside.commands, outside.launchd) = (NoCommands(), NoLaunchd())
    let core = try Assembly(config: testConfig, outside: outside).model.core
    #expect(LossPage.lastPrinted(core.service.lossPagePrinted) == "Not printed yet.")
    let day = Date(timeIntervalSince1970: 1_800_000_000)
    try core.service.lossPageWasPrinted(day)
    #expect(core.service.lossPagePrinted == day)
    #expect(LossPage.lastPrinted(day).hasPrefix("Last printed on "))
    let kept = String(decoding: try #require(try storage.load()), as: UTF8.self)
    #expect(kept.contains("lossPagePrinted") && !kept.contains("Before anything happens"))
  }

  @Test func withoutTheNamesThereIsNoPage() async throws {
    var outside = Assembly.Outside(vault: MemoryVault(), storage: MemoryStorage())
    outside.data = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    (outside.commands, outside.launchd) = (NoCommands(), NoLaunchd())
    let model = try Assembly(config: testConfig, outside: outside).model
    #expect(await model.lossPage() == nil)
  }
}
