import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuSync

/// Says why nothing is live, and what helps. Each state has its own sentence.
struct LinkBanner: View {
  let workspace: Workspace
  let stage: Stage
  /// A short reconnect is not worth a word.
  @State private var isSlow = false
  private static let patience: Duration = .seconds(3)

  @State private var explains = false
  /// Two sheets cannot change places at once, so the page comes when this one is gone.
  @State private var opensUpdate = false

  var body: some View {
    Group {
      if let look {
        Button {
          explains = true
        } label: {
          Banner(Text(short), symbol: look.symbol)
        }
        .buttonStyle(RowStyle())
        .accessibilityHint("Says what helps")
        .accessibilityIdentifier("link.banner")
        .transition(.opacity)
        .sheet(isPresented: $explains, onDismiss: update) { sheet(look).sheetLook() }
      }
    }
    .animation(Motion.calm(Motion.settle), value: workspace.link)
    .task(id: workspace.link) {
      isSlow = false
      guard workspace.link == .connecting else { return }
      try? await Task.sleep(for: Self.patience)
      if !Task.isCancelled { isSlow = true }
    }
  }

  private func update() {
    guard opensUpdate else { return }
    opensUpdate = false
    Task { await stage.perform(.open(surface: UpdateSurface.id, [:]), card: nil) }
  }

  private func sheet(_ look: LinkWords) -> some View {
    AskSheet {
      Avatar(.app, state: .asleep, size: Size.Avatar.sheet)
      HeroWords(title: Text(look.title), line: nil)
      Text(look.words).font(Letters.message).foregroundStyle(Tint.text2)
        .multilineTextAlignment(.center)
      if let lastSeen = workspace.lastSeen {
        Text(verbatim: lastSeen).font(Letters.small).foregroundStyle(Tint.text2)
      }
    } buttons: {
      LinkHelp(workspace: workspace) {
        explains = false
      } update: {
        opensUpdate = true
      }
    }
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("link.sheet")
  }

  private var look: LinkWords? {
    if workspace.link == .connecting, !isSlow { return nil }
    return LinkWords(workspace.link)
  }

  private var short: String {
    switch workspace.link {
    case .hostSilent, .unreachable, .daemonDown:
      guard let date = workspace.lastContact else { return "Not connected" }
      return "Not connected · last seen \(Words.moment(date, now: workspace.now()))"
    case .notVerified: return "This is not your Mac"
    case .noInternet: return "No internet"
    case .signInPage: return "This network wants you to sign in"
    case .notListed: return "Pair this \(Compat.deviceWord) again"
    case .connecting: return "Connecting"
    case .paused: return "Paused on your Mac"
    case .tooOld(.app, _): return "This app needs an update"
    case .tooOld(.daemon, _): return "Xinu Host needs an update"
    case .updateWaits: return "Your Mac waits for your word"
    case .clock: return "The clocks do not match"
    case .live, .revoked: return ""
    }
  }
}

/// The approval key of this device is dead, because the face it was made for changed (rule 25).
struct KeyBanner: View {
  let workspace: Workspace
  @Environment(Client.self) private var client: Client?
  @State private var explains = false

  var body: some View {
    if !workspace.canApprove {
      Button {
        explains = true
      } label: {
        Banner(Text("This \(Compat.deviceWord) cannot approve"), symbol: "faceid")
      }
      .buttonStyle(RowStyle())
      .accessibilityHint("Says what helps")
      .accessibilityIdentifier("key.notice")
      .sheet(isPresented: $explains) {
        AskSheet {
          Avatar(.app, state: .waiting, size: Size.Avatar.sheet)
          HeroWords(title: Text("This \(Compat.deviceWord) cannot approve"), line: nil)
          Text(
            "The face or finger that it knows has changed. You can still read, write and say no. Pair again to approve."
          )
          .font(Letters.message).foregroundStyle(Tint.text2).multilineTextAlignment(.center)
        } buttons: {
          Pill(size: .large, id: "key.pair_again") {
            explains = false
            client?.beginPairing(.newKeys)
          } words: {
            Text("Pair again")
          }
        }
        .sheetLook()
      }
    }
  }
}
