import HelperCore
import SwiftUI

/// The one page to keep away from this Mac, as a Mac that is lost cannot print it any more (R-276).
struct PrintWindow: View {
  let model: HostModel
  @State private var page: LossPage?
  @State private var isAsking = true
  @State private var printed: Date?

  var body: some View {
    VStack(spacing: 0) {
      if let page {
        Paper(page: page)
      } else if isAsking {
        ProgressView("Asking Xinu Bot for the names…")
          .frame(maxWidth: .infinity, maxHeight: .infinity)
      } else {
        ContentUnavailableView {
          Label("The Names Are Not Known", systemImage: "printer")
        } description: {
          Text("Xinu Bot fills in what is connected and paired. Start it, then try again.")
        } actions: {
          Button("Try Again") { Task { await fill() } }
        }
      }
      Divider()
      HStack(spacing: 16) {
        VStack(alignment: .leading) {
          Text(LossPage.lastPrinted(printed))
          Text("Keep it on paper, away from this Mac and from the recovery key.")
            .foregroundStyle(.secondary)
        }
        Spacer()
        Button("Print…", action: putOnPaper).keyboardShortcut("p").disabled(page == nil)
      }
      .padding()
    }
    .frame(minWidth: 580, minHeight: 560)
    .task { await fill() }
    // Nothing of it stays behind a closed window.
    .onDisappear { page = nil }
  }

  private func fill() async {
    isAsking = true
    defer { isAsking = false }
    printed = model.core.service.lossPagePrinted
    page = await model.lossPage()
  }

  private func putOnPaper() {
    guard page?.putOnPaper() == true else { return }
    Task {
      await model.attempt { try model.core.service.lossPageWasPrinted(Date()) }
      printed = model.core.service.lossPagePrinted
    }
  }
}

extension LossPage {
  static func lastPrinted(_ date: Date?) -> String {
    date.map { "Last printed on \($0.formatted(date: .long, time: .omitted))." }
      ?? "Not printed yet."
  }
}

extension HostModel {
  /// Nil while Xinu Bot does not say what is connected: a page without the names would look complete.
  func lossPage(at now: Date = Date()) async -> LossPage? {
    guard let page = LossPage.read(), let losses = try? await core.losses() else { return nil }
    return LossPage(
      page: page, losses: losses, day: now.formatted(date: .long, time: .omitted))
  }
}

/// The page as it will lie on the desk.
private struct Paper: NSViewRepresentable {
  static let width: CGFloat = 504
  let page: LossPage

  func makeNSView(context: Context) -> NSScrollView {
    let scroll = NSScrollView()
    scroll.hasVerticalScroller = true
    scroll.backgroundColor = .white
    scroll.contentInsets = NSEdgeInsets(top: 28, left: 28, bottom: 28, right: 28)
    scroll.automaticallyAdjustsContentInsets = false
    return scroll
  }
  func updateNSView(_ scroll: NSScrollView, context: Context) {
    guard context.coordinator.shown != page else { return }
    context.coordinator.shown = page
    let paper = page.paper(width: Self.width)
    scroll.documentView = paper
    paper.scroll(NSPoint(x: 0, y: -scroll.contentInsets.top))
  }

  func makeCoordinator() -> Coordinator { Coordinator() }
  final class Coordinator { var shown: LossPage? }
}
