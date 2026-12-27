import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// Whether this phone may say roughly where it is, when the owner asks about something near (R-589).
struct NearMePage: View {
  let workspace: Workspace
  let stage: Stage

  private var nearMe: NearMe { workspace.nearMe }
  private var words: NearMeWords { NearMeWords(nearMe) }

  var body: some View {
    SidePage("Near me", id: "near_me") {
      VStack(alignment: .leading, spacing: Space.l) {
        Hero(
          .app, state: words.state == .on ? .done : words.state == .off ? .idle : .waiting,
          title: Text(verbatim: words.title), line: Text(verbatim: words.line)
        )
        .accessibilityIdentifier("near_me.state")
        if words.state == .on || words.state == .off {
          Facts {
            ForEach(NearMeWords.facts, id: \.name) { fact in
              FactRow(Text(verbatim: fact.name)) { Text(verbatim: fact.value) }
            }
          }
          .padding(.horizontal, Space.page)
        }
      }
    } buttons: {
      switch words.state {
      case .off:
        Pill("Allow", size: .large, id: "near_me.allow", action: allow)
          .disabled(!workspace.link.isLive || !workspace.canApprove)
      case .refused:
        Pill("Open Settings", size: .large, id: "near_me.settings") { nearMe.openSettings() }
      case .on, .tooOld: EmptyView()
      }
      if nearMe.isOn {
        Pill("Turn off", .pale, size: .large, id: "near_me.off") {
          Task { await nearMe.turnOff() }
        }
      }
    }
    // Whoever comes back from the settings of the phone finds here what they chose there.
    .task(id: Seen(isAttended: workspace.isAttended, isLive: workspace.link.isLive)) {
      await nearMe.look()
    }
  }

  private struct Seen: Equatable {
    let isAttended: Bool
    let isLive: Bool
  }

  /// The phone asks first, then the sheet for the signature comes.
  private func allow() {
    Task {
      guard await nearMe.mayAsk() else { return }
      let body = OwnerPlace(expiresAt: 0, epoch: 0, deviceId: "", nonce: "")
      await stage.perform(.sign(.owner(.ownerPlace(body))), card: nil)
    }
  }
}

/// What the page, its card and the sheet say of it.
struct NearMeWords {
  enum State: Equatable {
    case off, on
    /// The phone itself says no.
    case refused
    case tooOld
  }
  let state: State

  @MainActor init(_ nearMe: NearMe) {
    self.init(isOn: nearMe.isOn, isRefused: nearMe.access == .refused, isTooOld: nearMe.isTooOld)
  }

  init(isOn: Bool, isRefused: Bool, isTooOld: Bool = false) {
    state = isTooOld ? .tooOld : isRefused ? .refused : isOn ? .on : .off
  }

  var title: String {
    switch state {
    case .off: "Ask about what is near you"
    case .on: "This phone may say roughly where you are"
    case .refused: "Location is off for Xinu Bot"
    case .tooOld: "Your Mac needs an update"
    }
  }

  var line: String {
    switch state {
    case .off: "“Will it rain?” or “Coffee near me”, without naming the place."
    case .on: "Only when you ask about something near you."
    case .refused:
      "Turn it on in the settings of your phone, under Xinu Bot. Until then your bots ask you for the place."
    case .tooOld: "Update Xinu Bot on your Mac. Until then your bots ask you for the place."
    }
  }

  /// Below "Near me", among the other cards.
  var card: String {
    switch state {
    case .off: "Off"
    case .on: "Roughly, and only when you ask"
    case .refused: "Off in the settings of your phone"
    case .tooOld: "Needs an update on your Mac"
    }
  }

  static let facts: [(name: String, value: String)] = [
    ("When", "For a question that you ask on this phone, while Xinu Bot is open"),
    ("How exactly", "To about 10 km for the weather, and about 1 km for places"),
    ("Who gets it", "The weather service or the map that is asked, without your name"),
    ("Kept", "Nowhere in Xinu Bot"),
  ]

  /// What the owner puts their face to.
  static let signed: [(String, String?)] = [
    ("You say", "When I ask about something near me, my phone may say roughly where I am"),
    ("How exactly", facts[1].value),
    ("Kept", facts[3].value),
  ]
}
