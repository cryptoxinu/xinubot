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
  /// Two sheets cannot change places at once, so what the owner chose comes when this one is gone.
  @State private var next: Next?
  private enum Next { case update, resume }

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
        .sheet(isPresented: $explains, onDismiss: goOn) { sheet(look).sheetLook() }
      }
    }
    .animation(Motion.calm(Motion.settle), value: workspace.link)
    // A sheet that went with its reason does not come again with the next one.
    .onChange(of: look == nil) { if look == nil { explains = false } }
    .task(id: workspace.link) {
      isSlow = false
      guard workspace.link == .connecting else { return }
      try? await Task.sleep(for: Self.patience)
      if !Task.isCancelled { isSlow = true }
    }
  }

  private func goOn() {
    guard let next else { return }
    self.next = nil
    let effect: ActionEffect =
      switch next {
      case .update: .open(surface: UpdateSurface.id, [:])
      case .resume: .sign(.owner(OwnerAsk.resume))
      }
    Task { await stage.perform(effect, card: nil) }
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
      if workspace.link == .paused {
        Pill("Let them work again", size: .large, id: "link.resume") {
          next = .resume
          explains = false
        }
      }
      LinkHelp(workspace: workspace) {
        explains = false
      } update: {
        next = .update
      }
    }
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("link.sheet")
  }

  private var look: LinkWords? {
    // The sheet hangs on the banner. While it is open every try to connect leaves both where they are, or what it has to
    // say about that try would go with it.
    if workspace.link == .connecting, !isSlow, !explains { return nil }
    return LinkWords.banner(workspace)
  }

  private var isRestarting: Bool {
    LinkWords.restarting(
      workspace.link, backAt: workspace.news.macBackAt, now: workspace.now()) != nil
  }

  private var short: String {
    if isRestarting { return "The Mac is restarting" }
    let isOwn = workspace.hostedBy == nil
    if LinkWords.emptied(workspace.link, by: workspace.news.emptied) != nil {
      let isPaused = workspace.link == .paused
      if !isOwn {
        return isPaused
          ? "Your bot’s computer is nearly out of power"
          : "Your bot’s computer is probably out of power"
      }
      if workspace.news.emptied?.source == .ups {
        return isPaused
          ? "The UPS of your Mac is nearly empty" : "The UPS of your Mac is probably empty"
      }
      return isPaused
        ? "The battery of your Mac is nearly empty" : "The battery of your Mac is probably empty"
    }
    switch workspace.link {
    case .hostSilent, .unreachable, .daemonDown:
      guard let date = workspace.lastContact else { return "Not connected" }
      return "Not connected · last seen \(Words.moment(date, now: workspace.now()))"
    case .notVerified: return isOwn ? "This is not your Mac" : "This is not your bot"
    case .noInternet: return "No internet"
    case .signInPage: return "This network wants you to sign in"
    case .notListed: return "Pair this \(Compat.deviceWord) again"
    case .connecting: return "Connecting"
    case .paused: return isOwn ? "Paused on your Mac" : "Paused"
    case .tooOld(.app, _): return "This app needs an update"
    case .tooOld(.daemon, _): return "Xinu Host needs an update"
    case .updateWaits:
      return isOwn ? "Your Mac waits for your word" : "Your bot waits for your word"
    case .noticeWaits: return "Read who runs this computer"
    case .clock: return "The clocks do not match"
    case .live, .revoked: return ""
    }
  }
}

/// The approval key of this device is dead, because the face or the fingers it was made for changed (rule 25), or the
/// owner has not said yet that the device is theirs. One that approves nothing by its nature says so on its own page
/// alone.
struct KeyBanner: View {
  let workspace: Workspace
  @Environment(Client.self) private var client: Client?
  @State private var explains = false

  var body: some View {
    if workspace.approving.isUrgent {
      Button {
        explains = true
      } label: {
        Banner(Text(workspace.approving.title), symbol: Compat.isPhone ? "faceid" : "touchid")
      }
      .buttonStyle(RowStyle())
      .accessibilityHint("Says what helps")
      .accessibilityIdentifier("key.notice")
      .sheet(isPresented: $explains) {
        AskSheet {
          Avatar(.app, state: .waiting, size: Size.Avatar.sheet)
          HeroWords(title: Text(workspace.approving.title), line: nil)
          Text(workspace.approving.line).font(Letters.message).foregroundStyle(Tint.text2)
            .multilineTextAlignment(.center)
        } buttons: {
          if workspace.approving.canPairAgain {
            Pill(size: .large, id: "key.pair_again") {
              explains = false
              client?.pairAgain()
            } words: {
              Text("Pair again")
            }
          }
        }
        .sheetLook()
      }
    }
  }
}

/// Why the earlier Mac is not paused, after the owner has tried.
struct EarlierMacRefusal: View {
  let state: EarlierMac

  var body: some View {
    switch state {
    case .notPaused: Text("It did not take the pause.").foregroundStyle(Tint.danger)
    case .unsure:
      Text("It is not known whether it took the pause. Try again.").foregroundStyle(Tint.danger)
    case .down:
      Text(
        "Xinu Bot did not come up on it, so your bots do nothing there for now. Try again later."
      )
      .foregroundStyle(Tint.ink)
    case .quiet, .answers, .pausing, .paused: EmptyView()
    }
  }
}

/// After a restore the earlier Mac may wake up and work beside the new one (L34 rule 32). It can be paused from here for
/// as long as it answers.
struct EarlierMacBanner: View {
  let earlier: EarlierMacWatch
  @State private var explains = false

  var body: some View {
    Group {
      if earlier.state.isUnpaused {
        Button {
          explains = true
        } label: {
          Banner(Text("Your earlier Mac still answers"), symbol: "exclamationmark.triangle")
        }
        .buttonStyle(RowStyle())
        .accessibilityHint("Says what helps")
        .accessibilityIdentifier("earlier.banner")
        .transition(.opacity)
        .sheet(isPresented: $explains) { sheet.sheetLook() }
      }
    }
    .animation(Motion.calm(Motion.settle), value: earlier.state)
  }

  private var sheet: some View {
    AskSheet {
      Avatar(.app, state: .waiting, size: Size.Avatar.sheet)
      HeroWords(title: Text("Your earlier Mac still answers"), line: nil)
      Text(
        "Your bots went on with the Mac that came back from a backup. With both at work, things can happen twice."
      )
      .font(Letters.message).foregroundStyle(Tint.text2).multilineTextAlignment(.center)
      EarlierMacRefusal(state: earlier.state).font(Letters.second).multilineTextAlignment(.center)
    } buttons: {
      Pill("Pause the earlier Mac", size: .large, id: "earlier.pause") {
        Task {
          await earlier.pause()
          if earlier.state == .paused { explains = false }
        }
      }
      .disabled(earlier.state == .pausing)
      WordButton("Leave it on", id: "earlier.leave") {
        explains = false
        earlier.leaveOn()
      }
      .frame(minHeight: Size.touch).disabled(earlier.state == .pausing)
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("earlier.sheet")
  }
}
