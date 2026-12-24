import SwiftUI
import XinuCards
import XinuCompat
import XinuSync

/// Says why nothing is live, and what helps. Each state has its own sentence.
struct LinkBanner: View {
  let workspace: Workspace
  @Environment(Client.self) private var client: Client?
  /// A short reconnect is not worth a word.
  @State private var isSlow = false
  private static let patience: Duration = .seconds(3)

  var body: some View {
    Group {
      if let look {
        HStack(alignment: .firstTextBaseline, spacing: Space.m) {
          Image(systemName: look.symbol).foregroundStyle(look.tint).accessibilityHidden(true)
          VStack(alignment: .leading, spacing: Space.xs) {
            Text(look.words).font(Letters.notice)
            if let contact = lastContact {
              Text("Last contact: \(contact)").font(Letters.note).foregroundStyle(Tint.quiet)
            }
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          action
        }
        .padding(Space.m)
        .ground(.notice)
        .padding(.horizontal, Space.l)
        .padding(.vertical, Space.xs)
        .background(Tint.canvas)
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
    case .hostSilent, .daemonDown, .clock, .unreachable:
      button("Try again") { await workspace.retry() }
    case .notVerified, .notListed:
      VStack(alignment: .trailing, spacing: Space.s) {
        button("Try again") { await workspace.retry() }
        button("Pair again", id: "link.pair_again") { client?.beginPairing(.newKeys) }
      }
    default: EmptyView()
    }
  }

  private func button(
    _ title: LocalizedStringKey, id: String = "link.action", _ act: @escaping () async -> Void
  ) -> some View {
    QuietButton(title, .line, id: id) { Task { await act() } }
  }

  private var lastContact: String? {
    if case .hostSilent = workspace.link { return nil }
    return quietSince
  }

  private var quietSince: String? {
    guard !workspace.link.isLive, let date = workspace.lastContact else { return nil }
    return Words.moment(date, now: workspace.now())
  }

  private var look: (words: LocalizedStringKey, symbol: String, tint: Color)? {
    switch workspace.link {
    case .live, .revoked: nil
    case .connecting:
      isSlow ? ("Connecting to your Mac", "arrow.triangle.2.circlepath", Tint.quiet) : nil
    case .noInternet:
      (
        "This \(Compat.deviceWord) is offline. What you write is sent when it is back.",
        "wifi.slash", Tint.warn
      )
    case .signInPage:
      ("This network wants you to sign in first.", "wifi.exclamationmark", Tint.warn)
    case .unreachable:
      ("Your Mac cannot be reached from here. It keeps trying.", "wifi.slash", Tint.warn)
    case .hostSilent:
      if let quietSince {
        (
          "Your Mac has been quiet since \(quietSince). It may be asleep, or waiting for you to log in after a restart.",
          "moon.zzz.fill", Tint.warn
        )
      } else {
        (
          "Your Mac is quiet. It may be asleep, or waiting for you to log in after a restart.",
          "moon.zzz.fill", Tint.warn
        )
      }
    case .notListed:
      (
        "Your Mac does not know this \(Compat.deviceWord) any more. Pair it again to go on. You can still read.",
        "person.crop.circle.badge.questionmark", Tint.warn
      )
    case .daemonDown:
      (
        "Your Mac is on, but Xinu Bot is not answering. Open Xinu Host there to start it again.",
        "exclamationmark.triangle.fill", Tint.warn
      )
    case .notVerified:
      (
        "This computer did not prove that it is your Mac. Nothing was sent, and what is here stays locked to your Mac. If you restored it from a backup, pair again.",
        "exclamationmark.octagon.fill", Tint.bad
      )
    case .paused:
      ("Xinu Bot is paused. Bots do not work until you resume.", "pause.circle.fill", Tint.warn)
    case .tooOld(.app, isProven: false):
      (
        "This app is too old for your bot’s computer. Update it to go on. You can still read.",
        "arrow.down.app.fill", Tint.warn
      )
    case .tooOld(.daemon, isProven: false):
      (
        "Xinu Host on your bot’s computer is too old for this app. Update it there. You can still read.",
        "arrow.down.app.fill", Tint.warn
      )
    case .tooOld(.app, _):
      (
        "This app is too old for your bot’s computer. Update it to go on. You can still read, stop and deny.",
        "arrow.down.app.fill", Tint.warn
      )
    case .tooOld(.daemon, _):
      (
        "Xinu Host on your bot’s computer is too old for this app. Update it there. You can still read, stop and deny.",
        "arrow.down.app.fill", Tint.warn
      )
    case .clock(let seconds):
      (
        "The clocks of this \(Compat.deviceWord) and your Mac are \(abs(seconds)) seconds apart. Set both to automatic.",
        "clock.badge.exclamationmark", Tint.warn
      )
    }
  }
}
