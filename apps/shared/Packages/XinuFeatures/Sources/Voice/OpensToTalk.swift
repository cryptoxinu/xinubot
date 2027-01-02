import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// "Start Talking" while no talk is on the screen opens the newest one, which then listens.
struct OpensToTalk: ViewModifier {
  let workspace: Workspace
  let stage: Stage
  let roster: RosterModel
  @Binding var jump: Place?
  @Environment(\.talkGear) private var gear

  func body(content: Content) -> some View {
    // A talk that is there takes the wish at once, and that ends this.
    content.task(id: TalkCommand.shared.wish) {
      // Whoever called a bot by its name has its talk opened already.
      guard let gear, let wish = TalkCommand.shared.wish, wish.onlyStarts, wish.thread == nil
      else { return }
      let voice = Voice.of(stage, gear, workspace)
      for _ in 0..<Self.looks {
        guard (try? await Task.sleep(for: .milliseconds(500))) != nil else { return }
        if voice.field == nil, let newest = Self.newest(roster.entries.flatMap(\.threads)) {
          jump = .thread(newest)
          return
        }
      }
    }
  }

  /// After a start the list may still be on its way.
  private static let looks = 20

  static func newest(_ threads: [ThreadSummary]) -> ThreadId? {
    threads.max { Self.moved($0) < Self.moved($1) }?.id
  }
  private static func moved(_ talk: ThreadSummary) -> Millis {
    talk.last?.createdAt ?? talk.thread.createdAt
  }
}
