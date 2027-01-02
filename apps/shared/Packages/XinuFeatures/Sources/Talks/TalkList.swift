import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore

/// All talks of one bot: what stands on top, the others, what sleeps, what is put away, and what it was asked from
/// elsewhere.
struct TalkList: View {
  let entry: RosterModel.Entry
  let stage: Stage
  let now: Date
  let open: (ThreadId) -> Void
  let save: (ThreadId) -> Void
  @State private var showsAway = false

  var body: some View {
    Group {
      group("On top", entry.threads.filter { $0.thread.pinnedAt != nil })
      group("Threads", entry.threads.filter { $0.thread.pinnedAt == nil })
      group("Asleep", entry.asleep)
      group("Asked from other talks", entry.asides)
      if !entry.away.isEmpty {
        Disclosing("Put away", count: entry.away.count, isOpen: $showsAway, id: "talks.away")
        if showsAway { rows(entry.away) }
      }
    }
  }

  @ViewBuilder private func group(
    _ title: LocalizedStringKey, _ threads: [ThreadSummary]
  ) -> some View {
    if !threads.isEmpty {
      GroupLabel(title).padding(.top, Space.m)
      rows(threads)
    }
  }

  private func rows(_ threads: [ThreadSummary]) -> some View {
    ForEach(threads) { thread in
      TalkRow(thread: thread, now: now) { open(thread.id) }
        .contextMenu {
          TalkMenu(thread: thread.thread, stage: stage) { save(thread.id) }
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: false) { swipe(thread.thread) }
    }
  }

  @ViewBuilder private func swipe(_ thread: ThreadRecord) -> some View {
    let isLive = stage.host.link.isLive
    if thread.archivedAt != nil {
      Button("Bring back", systemImage: "tray.and.arrow.up") {
        Task { await stage.move(thread, .bringBack) }
      }
      .tint(Tint.fill).disabled(!isLive)
    } else {
      Button("Put away", systemImage: "archivebox") {
        Task { await stage.move(thread, .putAway) }
      }
      .tint(Tint.fill).disabled(!isLive)
      if thread.asleepUntil == nil {
        Button("Sleep", systemImage: "moon.zzz") { stage.surface = SleepSurface.route(thread) }
          .tint(Tint.fill).disabled(!isLive)
      } else {
        Button("Wake it", systemImage: "sunrise") { Task { await stage.move(thread, .wake) } }
          .tint(Tint.fill).disabled(!isLive)
      }
    }
  }
}

/// A heading that opens what stands below it.
private struct Disclosing: View {
  let title: LocalizedStringKey
  let count: Int
  @Binding var isOpen: Bool
  let id: String
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  init(_ title: LocalizedStringKey, count: Int, isOpen: Binding<Bool>, id: String) {
    (self.title, self.count, self.id) = (title, count, id)
    _isOpen = isOpen
  }

  var body: some View {
    Button {
      withAnimation(Motion.unless(reduceMotion, Motion.settle)) { isOpen.toggle() }
    } label: {
      ListRow(Text(title)) {
        EmptyView()
      } end: {
        HStack(spacing: Space.s) {
          Text(verbatim: String(count))
          Image(systemName: isOpen ? "chevron.up" : "chevron.down").accessibilityHidden(true)
        }
      }
    }
    .buttonStyle(RowStyle())
    .accessibilityElement(children: .combine)
    .accessibilityValue(isOpen ? Text("Shown") : Text("Hidden"))
    .accessibilityIdentifier(id)
  }
}

/// One talk: what it is about, its last words and when.
private struct TalkRow: View {
  let thread: ThreadSummary
  let now: Date
  let open: () -> Void

  var body: some View {
    Button(action: open) {
      ListRow(
        Text(verbatim: thread.thread.title.isEmpty ? "Untitled" : thread.thread.title), line: line
      ) {
        EmptyView()
      } end: {
        if let last = thread.last {
          Text(verbatim: Words.when(Date(millis: last.createdAt), now: now)).font(Letters.small)
        }
      }
      .lineLimit(1)
    }
    .buttonStyle(RowStyle())
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("thread.\(thread.id)")
  }

  /// Of one that sleeps, when it comes back.
  private var line: Text? {
    if let until = thread.thread.asleepUntil {
      return Text(verbatim: TalkShelf.sleeps(until: until, now: now))
    }
    return thread.last.map { Text(verbatim: BotRow.preview($0)) }
  }
}
