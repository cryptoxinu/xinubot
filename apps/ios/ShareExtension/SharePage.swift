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
      case .place: place
      case .saved(let isForVault):
        let words =
          isForVault
          ? "Locked. It goes into your vault as soon as you open the app."
          : "Saved. Open the app to send it."
        said(words)
          .task {
            AccessibilityNotification.Announcement(words).post()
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
      if SharesToVault.isOn {
        Pill("Put into the vault", .pale, size: .large, id: "share.vault") { session.askPlace() }
      }
      Pill("Cancel", .pale, size: .large, id: "share.cancel") {
        session.discard()
        close()
      }
    }
  }

  /// Neither a bot nor an AI model gets it, so nothing else is asked here.
  private var place: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      Text("Where in your vault?").font(Letters.question).foregroundStyle(Tint.ink)
        .accessibilityAddTraits(.isHeader)
      Text("Your Mac sorts and locks it. No AI model sees it.").font(Letters.detail)
        .foregroundStyle(Tint.text2)
      Spacer(minLength: Space.m)
      ForEach(SharesToVault.spaces, id: \.slug) { space in
        Pill(LocalizedStringKey(space.name), size: .large, id: "share.vault.\(space.slug)") {
          session.save(vault: space.slug)
        }
      }
      Pill("Back", .pale, size: .large, id: "share.back") { session.back() }
    }
    .frame(maxHeight: .infinity, alignment: .top)
  }
}
