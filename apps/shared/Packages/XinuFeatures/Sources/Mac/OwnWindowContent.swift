import Look
import SwiftUI
import XinuCards
import XinuSync

/// One talk, or "Needs you", in a window of its own.
public struct OwnWindowContent: View {
  private let window: OwnWindow
  private let around: MacAround
  private let showMain: @MainActor () -> Void
  /// The talk is gone, and its window goes with it.
  private let close: @MainActor () -> Void

  public init(
    _ window: OwnWindow, around: MacAround, showMain: @escaping @MainActor () -> Void,
    close: @escaping @MainActor () -> Void
  ) {
    (self.window, self.around, self.showMain, self.close) = (window, around, showMain, close)
  }

  public var body: some View {
    if let open = around.open, case .open(let workspace) = WindowSession(around.client),
      workspace === open.workspace
    {
      content(open)
        .environment(\.ownFind, around.desk.find(in: window))
        .environment(\.headerLead, Size.Mac.windowButtons - Space.m)
        .modifier(
          AwayFromMain(workspace: workspace, stage: open.stage, showMain: showMain)
        )
        .onChange(of: open.isThere(window)) { _, isThere in if !isThere { close() } }
    } else {
      Cover()
    }
  }

  @ViewBuilder private func content(_ open: OpenAround) -> some View {
    let roster = open.roster
    switch window {
    case .thread(let id):
      ThreadScreen(
        id, bot: roster.face(of: id), state: roster.state(of: id),
        threads: roster.siblings(of: id), bots: roster.bots, stage: open.stage,
        workspace: open.workspace, openThread: { go(.thread($0)) }, go: go,
        openBot: { if let bot = roster.threads[id]?.thread.bot { go(.bot(bot)) } })
    case .inbox: InboxScreen(model: roster, stage: open.stage, go: go)
    }
  }

  /// Every other place is in the main window.
  private func go(_ place: Place) {
    showMain()
    around.desk.go(to: place)
  }
}
