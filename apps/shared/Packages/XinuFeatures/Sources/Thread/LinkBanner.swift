import SwiftUI
import XinuCards
import XinuCompat
import XinuSync

/// Says why nothing is live, and what helps. Each state has its own sentence.
struct LinkBanner: View {
  let workspace: Workspace
  /// A short reconnect is not worth a word.
  @State private var isSlow = false
  private static let patience: Duration = .seconds(3)

  var body: some View {
    Group {
      if let look {
        HStack(alignment: .firstTextBaseline, spacing: Space.m) {
          Image(systemName: look.symbol).foregroundStyle(look.tint).accessibilityHidden(true)
          VStack(alignment: .leading, spacing: Space.xs) {
            Text(look.words).font(.subheadline.weight(.medium))
            if let contact = lastContact {
              Text("Last contact: \(contact)").font(.footnote).foregroundStyle(Tint.quiet)
            }
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          action
        }
        .padding(Space.m)
        .background(Tint.card, in: .rect(cornerRadius: Corner.small))
        .overlay { RoundedRectangle(cornerRadius: Corner.small).strokeBorder(Tint.hairline) }
        .padding(.horizontal, Space.l)
        .padding(.vertical, Space.xs)
        .background(Compat.canvas)
        .transition(.opacity)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("link.banner")
      }
    }
    .animation(Motion.settle, value: workspace.link)
    .task(id: workspace.link) {
      isSlow = false
      guard workspace.link == .connecting else { return }
      try? await Task.sleep(for: Self.patience)
      if !Task.isCancelled { isSlow = true }
    }
  }

  @ViewBuilder private var action: some View {
    switch workspace.link {
    case .offNetwork:
      button("Open network app") { await workspace.openNetworkApp() }
    case .hostSilent, .daemonDown, .notVerified, .clock:
      button("Try again") { await workspace.retry() }
    default: EmptyView()
    }
  }

  private func button(_ title: LocalizedStringKey, _ act: @escaping () async -> Void) -> some View {
    Button(title) { Task { await act() } }
      .font(.footnote.weight(.semibold))
      .buttonStyle(.bordered).buttonBorderShape(.capsule)
      .accessibilityIdentifier("link.action")
  }

  private var lastContact: String? {
    guard !workspace.link.isLive, let date = workspace.lastContact else { return nil }
    return Words.moment(date, now: workspace.now())
  }

  private var look: (words: LocalizedStringKey, symbol: String, tint: Color)? {
    switch workspace.link {
    case .live, .revoked: nil
    case .connecting:
      isSlow ? ("Connecting to your Mac", "arrow.triangle.2.circlepath", .secondary) : nil
    case .offNetwork:
      (
        "This \(Compat.deviceWord) is not connected to your private network", "network.slash",
        Tint.warn
      )
    case .hostSilent:
      (
        "Your Mac does not answer. It may be asleep, or waiting for you to log in after a restart.",
        "moon.zzz.fill", Tint.warn
      )
    case .daemonDown:
      (
        "Your Mac is on, but Xinu Bot is not answering. Open Xinu Host there to start it again.",
        "exclamationmark.triangle.fill", Tint.warn
      )
    case .notVerified:
      (
        "This host did not prove that it is your Mac. Nothing was sent.",
        "exclamationmark.octagon.fill", Tint.bad
      )
    case .paused:
      ("Xinu Bot is paused. Bots do not work until you resume.", "pause.circle.fill", Tint.warn)
    case .clock(let seconds):
      (
        "The clocks of this \(Compat.deviceWord) and your Mac are \(abs(seconds)) seconds apart. Set both to automatic.",
        "clock.badge.exclamationmark", Tint.warn
      )
    }
  }
}
