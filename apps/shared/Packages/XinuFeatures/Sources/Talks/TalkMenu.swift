import SwiftUI
import XinuCards
import XinuProtocol

/// What the owner does with a talk as a whole. The same in the talk itself and in the list of the talks of a bot.
struct TalkMenu: View {
  let thread: ThreadRecord
  let stage: Stage
  /// Reads the talk to save it as a file.
  let save: () -> Void

  var body: some View {
    Group {
      if thread.archivedAt != nil {
        act("Bring back", "tray.and.arrow.up", .bringBack, id: "talk.bring_back")
      } else {
        if thread.pinnedAt == nil {
          act("Keep on top", "pin", .pin, id: "talk.pin")
        } else {
          act("No longer on top", "pin.slash", .unpin, id: "talk.unpin")
        }
        if thread.asleepUntil == nil {
          Button("Let it sleep…", systemImage: "moon.zzz") {
            stage.surface = SleepSurface.route(thread)
          }
          .accessibilityIdentifier("talk.sleep")
        } else {
          act("Wake it", "sunrise", .wake, id: "talk.wake")
        }
        act("Put away", "archivebox", .putAway, id: "talk.put_away")
      }
      Button("Save as a file…", systemImage: "square.and.arrow.down", action: save)
        .accessibilityIdentifier("talk.save")
    }
    // The Mac may say no, and it writes the file.
    .disabled(!stage.host.link.isLive)
  }

  private func act(
    _ words: LocalizedStringKey, _ symbol: String, _ move: TalkShelf.Move, id: String
  ) -> some View {
    Button(words, systemImage: symbol) { Task { await stage.move(thread, move) } }
      .accessibilityIdentifier(id)
  }
}
