import Look
import SwiftUI
import XinuShared

/// Shows what goes along and takes a few words about it. Which bot gets it is asked in the app, behind its lock.
struct SharePage: View {
  @Bindable var session: ShareSession
  let close: () -> Void
  @FocusState private var isWriting: Bool
  /// So long the last line stands there before the sheet closes by itself.
  private static let farewell: Duration = .seconds(2)

  var body: some View {
    VStack(alignment: .leading, spacing: Space.l) {
      switch session.step {
      case .reading:
        ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
          .accessibilityLabel("Reading what you share")
      case .ready: ready
      case .saved:
        said("Saved. Open the app to send it.")
          .task {
            AccessibilityNotification.Announcement("Saved. Open the app to send it.").post()
            try? await Task.sleep(for: Self.farewell)
            close()
          }
      case .failed(let why):
        said(why)
        Pill("Close", .pale, size: .large, id: "share.close", action: close)
      }
    }
    .padding(Space.page)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    .background(Tint.raised.ignoresSafeArea())
    .tint(Tint.ink)
  }

  private func said(_ words: String) -> some View {
    Text(words).font(Letters.note.medium).foregroundStyle(Tint.ink).multilineTextAlignment(.center)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .accessibilityIdentifier("share.said")
  }

  @ViewBuilder private var ready: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: Space.m) {
        ForEach(Array(session.items.enumerated()), id: \.offset) { SharedRow(item: $1) }
        ForEach(Array(session.left.enumerated()), id: \.offset) {
          Text($1).font(Letters.detail).foregroundStyle(Tint.text2)
        }
        TextField("Say something about it", text: $session.comment, axis: .vertical)
          .font(Letters.note).entryLook().focused($isWriting)
          .accessibilityIdentifier("share.comment")
      }
    }
    .scrollBounceBehavior(.basedOnSize)
    VStack(spacing: Space.s) {
      Pill("Keep for Xinu Bot", size: .large, id: "share.save") { session.save() }
      Pill("Cancel", .pale, size: .large, id: "share.cancel") {
        session.discard()
        close()
      }
    }
  }
}
