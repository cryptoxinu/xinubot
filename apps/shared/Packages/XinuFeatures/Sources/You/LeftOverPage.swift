import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuStore
import XinuSync

/// What the owner wrote in talks that the backup did not have. No talk shows it any more, so it is kept here until it
/// has gone into another one or was deleted.
struct LeftOverPage: View {
  let workspace: Workspace
  let roster: RosterModel
  let stage: Stage
  let go: (Place) -> Void
  @State private var items: [LeftOver]?
  @State private var deleting: LeftOver?

  var body: some View {
    SidePage("Not in the backup", id: "left") {
      VStack(alignment: .leading, spacing: Space.l) {
        Text(
          items?.isEmpty == true
            ? "Nothing is left here."
            : "You wrote this in talks that the backup of your Mac does not have. Nothing here is sent by itself."
        )
        .font(Letters.message).foregroundStyle(Tint.text2)
        .fixedSize(horizontal: false, vertical: true)
        ForEach(items ?? []) { card($0) }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, Space.page).padding(.top, Space.m)
    } buttons: {
    }
    .task { for await left in workspace.store.observeLeftOvers() { items = left } }
    .confirmationDialog(
      "Delete these words?", isPresented: isDeleting, titleVisibility: .visible,
      presenting: deleting
    ) { item in
      Button("Delete", role: .destructive) {
        attempt { try await workspace.store.drop(item) }
      }
    } message: { _ in
      Text("They are nowhere else.")
    }
  }

  private var isDeleting: Binding<Bool> {
    Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } })
  }

  private func card(_ item: LeftOver) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text(verbatim: Self.origin(item, now: workspace.now()))
        .font(Letters.small).foregroundStyle(Tint.text2)
      if !item.text.text.isEmpty {
        Text(verbatim: item.text.text).font(Letters.message).foregroundStyle(Tint.ink)
          .textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
      }
      ForEach(Array(item.text.attachments.enumerated()), id: \.offset) { _, file in
        Label {
          Text(verbatim: file.name)
        } icon: {
          Image(systemName: "paperclip")
        }
        .font(Letters.second).foregroundStyle(Tint.text2)
      }
      ViewThatFits(in: .horizontal) {
        HStack(spacing: Space.l) { actions(item) }
        VStack(alignment: .leading, spacing: Space.xs) { actions(item) }
      }
      .padding(.top, Space.xs)
    }
    .padding(Space.l).frame(maxWidth: .infinity, alignment: .leading)
    .ground(.card)
    .accessibilityElement(children: .contain).accessibilityIdentifier("left.item")
  }

  @ViewBuilder private func actions(_ item: LeftOver) -> some View {
    WordMenu(id: "left.move") {
      ForEach(roster.pinned + roster.others) { entry in
        Button(entry.face.name) { put(item, with: entry) }
      }
    } words: {
      Text("Put into a talk").foregroundStyle(Tint.ink)
    }
    if !item.text.text.isEmpty {
      WordButton("Copy", .ink, id: "left.copy") { Compat.copy(item.text.text) }
    }
    WordButton("Delete", .danger, id: "left.delete") { deleting = item }
  }

  static func origin(_ item: LeftOver, now: Date) -> String {
    guard let at = item.sentAt else { return "Written and not sent" }
    return "Message · \(Words.moment(Date(millis: at), now: now))"
  }

  /// Into the field of the newest talk with that bot. The owner sees it there before it is sent.
  private func put(_ item: LeftOver, with entry: RosterModel.Entry) {
    attempt {
      let thread: ThreadId = try await roster.talk(with: entry)
      try await workspace.move(item, into: thread)
      go(.thread(thread))
    }
  }

  private func attempt(_ work: @escaping @MainActor () async throws -> Void) {
    Task { do { try await work() } catch { stage.problem = Words.problem(error) } }
  }
}

/// Leads there from the list of bots, for as long as something is left.
struct LeftOverBanner: View {
  let workspace: Workspace
  let open: () -> Void
  @State private var count = 0

  var body: some View {
    Group {
      if count > 0 {
        Button(action: open) { Banner(Text(Self.words(count)), symbol: "tray.full") }
          .buttonStyle(RowStyle())
          .accessibilityIdentifier("left.banner")
          .transition(.opacity)
      }
    }
    .animation(Motion.calm(Motion.settle), value: count)
    .task { for await left in workspace.store.observeLeftOvers() { count = left.count } }
  }

  static func words(_ count: Int) -> LocalizedStringKey {
    count == 1
      ? "1 thing you wrote is not in the backup"
      : "\(count) things you wrote are not in the backup"
  }
}
