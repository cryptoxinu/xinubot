import SwiftUI
import XinuCards
import XinuSync

/// What a page shows of the Mac and no table of this device holds. It is read while the page is there and kept nowhere.
@MainActor @Observable
final class Reading<Answer: Decodable & Sendable> {
  private(set) var value: Answer?
  /// Why there is nothing to show.
  private(set) var problem: String?

  func read(_ path: String, of workspace: Workspace) async {
    do {
      value = try await workspace.load(path)
      problem = nil
    } catch is CancellationError {} catch { problem = Words.problem(error) }
  }
}

extension View {
  /// Reads at once, again with each connection, after each signature, and when `news` says that something changed.
  func rereads(
    _ workspace: Workspace, _ stage: Stage, on news: Int = 0, _ work: @escaping () async -> Void
  ) -> some View {
    task(
      id: Moment(isLive: workspace.link.isLive, isSigning: stage.signing != nil, news: news)
    ) {
      if workspace.link.isLive, stage.signing == nil { await work() }
    }
  }
}

private struct Moment: Equatable {
  let isLive: Bool
  let isSigning: Bool
  let news: Int
}
