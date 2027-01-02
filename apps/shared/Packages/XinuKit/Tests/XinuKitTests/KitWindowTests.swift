#if os(macOS)
  import Look
  import SwiftUI
  import Testing
  import XinuProtocol

  @testable import XinuKit

  @MainActor @Suite struct KitWindowTests {
    @Test(arguments: [ColorScheme.light, .dark])
    func nameAgeAndLivePageFitAtTheMinimumWidth(scheme: ColorScheme) throws {
      let model = KitModel(
        KitView(
          id: "v", rev: 1, title: "Trip",
          blocks: [.text(ProseBlock(id: "words", text: "The boat leaves at noon"))]))
      let page = KitWindow("Boats to Bergen", bot: .app, note: "as of 9:12") {
        KitPage(model, bot: .app) { _ in }
      }
      .drawnStill(at: Date(timeIntervalSince1970: 0))
      .environment(\.colorScheme, scheme)
      .frame(height: 540)
      let seen = Seen(page, width: 480)
      let head = try #require(seen.parts.first { $0.words.contains("Boats to Bergen") })
      #expect(head.words.contains("as of 9:12"))
      let text = try #require(seen.parts.first { $0.words.contains("The boat leaves at noon") })
      for part in [head, text] {
        #expect(part.frame.minX >= 0 && part.frame.maxX <= 481)
      }
    }
  }
#endif
