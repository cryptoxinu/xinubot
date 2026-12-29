import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync
import XinuWords

/// Why nothing is live, in one sentence, and what helps. Each state has its own.
struct LinkWords {
  let title: LocalizedStringKey
  let words: LocalizedStringKey
  let symbol: String

  private init(title: LocalizedStringKey, words: LocalizedStringKey, symbol: String) {
    self.title = title
    self.words = words
    self.symbol = symbol
  }

  /// What the banner over the talks says. A pause is no trouble with the link, so the pages that show one keep their own
  /// way of saying it.
  @MainActor static func banner(_ workspace: Workspace) -> LinkWords? {
    LinkWords(workspace)
      ?? emptied(workspace.link, by: workspace.news.emptied, host: workspace.hostedBy)
      ?? banner(workspace.link)
  }
  static func banner(_ link: LinkState, only: LinkRelay.Kind? = nil) -> LinkWords? {
    guard link == .paused else { return LinkWords(link, only: only) }
    return Self(
      title: "Xinu Bot is paused", words: "Your bots do nothing until you let them work again.",
      symbol: "pause")
  }

  /// With the owner's choice of one relay alone, and with the restart that the owner prepared.
  @MainActor init?(_ workspace: Workspace) {
    if let restart = Self.restarting(
      workspace.link, backAt: workspace.news.macBackAt, now: workspace.now())
    {
      self = restart
    } else if workspace.link != .paused,
      let empty = Self.emptied(
        workspace.link, by: workspace.news.emptied, host: workspace.hostedBy)
    {
      self = empty
    } else if let host = workspace.hostedBy, workspace.connection.view?.only == nil,
      let there = Self.hosted(workspace.link, by: host)
    {
      self = there
    } else {
      self.init(workspace.link, only: workspace.connection.view?.only)
    }
  }

  /// The battery of the Mac, or its UPS, was nearly empty when it was heard last. Nil when it was not, or the silence is on
  /// this side.
  static func emptied(_ link: LinkState, by low: HostLowPower?, host: String? = nil) -> LinkWords? {
    guard let low else { return nil }
    let percent = low.percent
    if let host { return emptiedThere(link, at: percent, host) }
    if low.source == .ups { return emptiedBox(link, at: percent) }
    switch link {
    case .paused:
      return Self(
        title: "The battery of your Mac is nearly empty",
        words:
          "It was at \(percent) percent, so everything has stopped before the Mac switches off. Plug it in, and your bots go on by themselves.",
        symbol: "battery.25percent")
    case .hostSilent, .daemonDown, .unreachable:
      return Self(
        title: "The battery of your Mac is probably empty",
        words:
          "It was at \(percent) percent and not plugged in when it was heard last. Plug it in and start it. What you write is sent when it is there.",
        symbol: "battery.0percent")
    default: return nil
    }
  }
  private static func emptiedBox(_ link: LinkState, at percent: Int) -> LinkWords? {
    switch link {
    case .paused:
      return Self(
        title: "The UPS of your Mac is nearly empty",
        words:
          "It was at \(percent) percent, so everything has stopped before the Mac switches off. Once the power is back, your bots go on by themselves.",
        symbol: "battery.25percent")
    case .hostSilent, .daemonDown, .unreachable:
      return Self(
        title: "The UPS of your Mac is probably empty",
        words:
          "It was at \(percent) percent and without power when it was heard last. Once the power is back, start the Mac if it does not start by itself. What you write is sent when it is there.",
        symbol: "battery.0percent")
    default: return nil
    }
  }

  private static func emptiedThere(_ link: LinkState, at percent: Int, _ host: String)
    -> LinkWords?
  {
    switch link {
    case .paused:
      return Self(
        title: "The computer of your bot is nearly out of power",
        words:
          "It was at \(percent) percent, so everything has stopped before it switches off. \(host) looks after it. Once it has power, your bots go on by themselves.",
        symbol: "battery.25percent")
    case .hostSilent, .daemonDown, .unreachable:
      return Self(
        title: "The computer of your bot is probably out of power",
        words:
          "It was at \(percent) percent and without power when it was heard last. \(host) looks after it. What you write is sent when it is there.",
        symbol: "battery.0percent")
    default: return nil
    }
  }

  /// On the computer of another person: nothing there can be done by whoever reads this, so it names who can. Nil where the
  /// words are the same as at a Mac of the own.
  static func hosted(_ link: LinkState, by host: String) -> LinkWords? {
    switch link {
    case .live, .paused, .revoked, .noInternet, .signInPage, .noticeWaits: return nil
    case .connecting:
      return Self(
        title: "Connecting to your bot",
        words: "It takes longer than usual. What you write is sent when it is there.",
        symbol: "arrow.triangle.2.circlepath")
    case .unreachable:
      return Self(
        title: "Your bot cannot be reached from here",
        words:
          "There is internet, and no way to the computer of \(host) answers. It keeps trying.",
        symbol: "wifi.slash")
    case .notListed:
      return Self(
        title: "Your bot does not know this \(Compat.deviceWord) any more",
        words: "Ask \(host) for a new code and pair it again to go on. You can still read.",
        symbol: "person.crop.circle.badge.questionmark")
    case .hostSilent:
      return Self(
        title: "Cannot reach your bot",
        words:
          "The computer of \(host) may be asleep, or \(host) may have stopped your bot. Ask them if it lasts.",
        symbol: "wifi.slash")
    case .daemonDown:
      return Self(
        title: "Xinu Bot is not answering",
        words: "The computer is on. \(host) can start your bot there again.",
        symbol: "wifi.slash")
    case .notVerified:
      return Self(
        title: "This did not prove that it is your bot",
        words:
          "Nothing was sent, and what is here stays locked to your bot. Ask \(host) whether something was changed there before you pair again.",
        symbol: "exclamationmark.triangle")
    case .tooOld(.app, let isProven):
      return Self(
        title: "This app is too old for your bot",
        words: isProven
          ? "Update it to go on. You can still read, stop and say no."
          : "Update it to go on. You can still read.",
        symbol: "arrow.down.circle")
    case .tooOld(.daemon, let isProven):
      return Self(
        title: "Your bot is too old for this app",
        words: isProven
          ? "\(host) can put a new version in place. You can still read, stop and say no."
          : "\(host) can put a new version in place. You can still read.",
        symbol: "arrow.down.circle")
    case .updateWaits:
      return Self(
        title: "Your bot waits for your word",
        words:
          "A new version of Xinu Bot did not come up there. Your bots are stopped until you say how to go on.",
        symbol: "arrow.uturn.backward.circle")
    case .clock(let seconds):
      return Self(
        title: "The clocks do not match",
        words:
          "This \(Compat.deviceWord) and the computer of \(host) are \(abs(seconds)) seconds apart. Set yours to automatic, and ask \(host) if it lasts.",
        symbol: "clock.badge.exclamationmark")
    }
  }

  /// Xinu Host goes on by itself this long after the time that was named, so the silence has another reason then.
  private static let givesUp = TimeInterval(News.givesUp) / 1000

  /// The Mac is away because the owner had it restarted. Nil when it is there, or away for another reason.
  static func restarting(_ link: LinkState, backAt: Millis?, now: Date) -> LinkWords? {
    switch link {
    case .connecting, .hostSilent, .daemonDown, .unreachable: break
    default: return nil
    }
    guard let back = backAt.map(Date.init(millis:)), now < back.addingTimeInterval(givesUp) else {
      return nil
    }
    let time = Words.moment(back, now: now)
    return Self(
      title: "The Mac is restarting",
      words: now < back
        ? "Back about \(time). What you write is sent when it is there."
        : "It was expected back about \(time). Somebody may have to log in there. What you write is sent when it is back.",
      symbol: "arrow.clockwise")
  }

  /// Nil when the link is well. `only`: the one relay that the owner lets carry, while there is another.
  init?(_ link: LinkState, only: LinkRelay.Kind? = nil) {
    if link.isLive || link == .revoked { return nil }
    if link == .unreachable, let only {
      self = Self(
        title: only == .own ? "Our relay does not answer" : "iroh's free relay does not answer",
        words: only == .own
          ? "You chose it alone, so nothing else takes over. With Automatic the free relay does, until ours is back."
          : "You chose it alone, so nothing else takes over. With Automatic our relay does, until it is back.",
        symbol: "wifi.slash")
      return
    }
    switch link {
    case .live, .paused, .revoked: return nil
    case .connecting:
      self = Self(
        title: "Connecting to your Mac",
        words: "It takes longer than usual. What you write is sent when it is there.",
        symbol: "arrow.triangle.2.circlepath")
    case .noInternet:
      self = Self(
        title: "No internet",
        words: "You can read everything here. What you write is sent when it is back.",
        symbol: "wifi.slash")
    case .signInPage:
      self = Self(
        title: "This network wants you to sign in",
        words: "Open its page in the browser first. What you write is sent when you are through.",
        symbol: "wifi.exclamationmark")
    case .unreachable:
      self = Self(
        title: "Your Mac cannot be reached from here",
        words: "There is internet, and no way to your Mac answers. It keeps trying.",
        symbol: "wifi.slash")
    case .notListed:
      self = Self(
        title: "Your Mac does not know this \(Compat.deviceWord) any more",
        words: "Pair it again to go on. You can still read.",
        symbol: "person.crop.circle.badge.questionmark")
    case .hostSilent:
      self = Self(
        title: "Cannot reach your Mac",
        words: "It may be asleep, or waiting for you to log in after a restart.",
        symbol: "wifi.slash")
    case .daemonDown:
      self = Self(
        title: "Xinu Bot is not answering",
        words: "Your Mac is on. Open Xinu Host there to start it again.",
        symbol: "wifi.slash")
    case .notVerified:
      self = Self(
        title: "This did not prove that it is your Mac",
        words:
          "Nothing was sent, and what is here stays locked to your Mac. If you restored it from a backup, scan its code and go on where you were.",
        symbol: "exclamationmark.triangle")
    // Only a host that proved who it is still takes a Stop and a No.
    case .tooOld(.app, let isProven):
      self = Self(
        title: "This app is too old for your Mac",
        words: isProven
          ? "Update it to go on. You can still read, stop and say no."
          : "Update it to go on. You can still read.",
        symbol: "arrow.down.circle")
    case .tooOld(.daemon, let isProven):
      self = Self(
        title: "Xinu Host on your Mac is too old",
        words: isProven
          ? "Update it there. You can still read, stop and say no."
          : "Update it there. You can still read.",
        symbol: "arrow.down.circle")
    case .updateWaits:
      self = Self(
        title: "Your Mac waits for your word",
        words:
          "A new version of Xinu Bot did not come up there. Your bots are stopped until you say how to go on.",
        symbol: "arrow.uturn.backward.circle")
    case .noticeWaits:
      self = Self(
        title: "Read who runs this computer",
        words: "Your bot answers once you have signed that you know it.",
        symbol: "person.2")
    case .clock(let seconds):
      self = Self(
        title: "The clocks do not match",
        words:
          "This \(Compat.deviceWord) and your Mac are \(abs(seconds)) seconds apart. Set both to automatic.",
        symbol: "clock.badge.exclamationmark")
    }
  }
}

/// What the owner can do about it from here.
struct LinkHelp: View {
  let workspace: Workspace
  let done: () -> Void
  /// Opens the page about updates.
  let update: () -> Void
  @State private var problem: String?
  @Environment(Client.self) private var client: Client?

  var body: some View {
    switch workspace.link {
    case .daemonDown, .clock: retry(.main)
    // A choice that got nowhere connects anew, and its page keeps what it says meanwhile.
    case .connecting where problem != nil || workspace.connection.trying != nil: away
    case .hostSilent, .unreachable: away
    case .notVerified, .notListed:
      Pill("Pair again", size: .large, id: "link.pair_again", action: pairAgain)
      retry(.pale)
    case .tooOld, .updateWaits:
      Pill("Show", size: .large, id: "link.update") {
        done()
        update()
      }
    default: EmptyView()
    }
  }

  @ViewBuilder private var away: some View {
    if workspace.connection.view?.only != nil {
      if let problem {
        Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.ink)
          .multilineTextAlignment(.center).accessibilityIdentifier("link.problem")
      }
      Pill("Use Automatic", size: .large, id: "link.automatic", action: automatic)
        .disabled(workspace.connection.trying != nil)
      retry(.pale)
    } else {
      retry(.main)
    }
    // A Mac in its place has another address, and only its code leads there.
    WordButton(
      workspace.hostedBy == nil
        ? "My Mac was replaced or restored" : "That computer was replaced or restored",
      id: "link.pair_again", action: pairAgain
    )
    .frame(minHeight: Size.touch)
  }

  /// The other relay may take over from now on. It goes over the first one that leads to the Mac (R-355, point 4).
  private func automatic() {
    problem = nil
    Task {
      do {
        try await workspace.connection.choose(.auto)
        done()
      } catch {
        guard let view = workspace.connection.view else { return }
        problem = WayWords(workspace, view).words(for: error)
      }
    }
  }

  private func pairAgain() {
    done()
    client?.pairAgain()
  }

  private func retry(_ kind: PillKind) -> some View {
    Pill("Try again", kind, size: .large, id: "link.action") {
      done()
      Task { await workspace.retry() }
    }
  }
}

extension Workspace {
  /// "Last seen 14:02"
  var lastSeen: String? {
    guard !link.isLive, let lastContact else { return nil }
    return "Last seen \(Words.moment(lastContact, now: now()))"
  }
}
