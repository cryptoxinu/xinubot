import Look
import SwiftUI
import XinuProtocol
import XinuSync

/// Whether the network that the server stands in is the owner's home. A yes is signed at the tap, and before it nothing
/// at home is looked for (R-464).
struct HomeQuestion: View {
  let model: RoomsModel
  let network: HouseNetwork

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      VStack(alignment: .leading, spacing: Space.s) {
        Text(verbatim: HomeWords.question(network))
          .font(Letters.heading).foregroundStyle(Tint.ink)
          .accessibilityAddTraits(.isHeader).accessibilityIdentifier("home.question")
        ForEach(HomeWords.facts(network, model.time), id: \.self) { fact in
          Text(verbatim: fact).font(Letters.second).foregroundStyle(Tint.text2)
        }
      }
      .fixedSize(horizontal: false, vertical: true)
      HomeProblem(model: model)
      // Beside each other only where both stand on one line.
      ViewThatFits(in: .horizontal) {
        Acts {
          no
        } main: {
          yes
        }
        VStack(alignment: .leading, spacing: Space.s) {
          yes
          no
        }
      }
      .disabled(model.isSayingHome)
    }
    .padding(Space.l).frame(maxWidth: .infinity, alignment: .leading).ground(.card)
  }

  private var yes: some View {
    Pill(LocalizedStringKey(HomeWords.yes(network)), id: "home.yes") { model.saysHome(network) }
  }

  private var no: some View {
    WordButton(LocalizedStringKey(HomeWords.no(network)), id: "home.no") {
      model.saysNoHome(network)
    }
    .padding(.trailing, Space.xs).padding(.vertical, Space.s)
  }
}

/// Once they have said no there is no question any more, and still a way to say yes.
struct HomeAfterAll: View {
  let model: RoomsModel
  let network: HouseNetwork

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      HomeProblem(model: model)
      Pill("This is my home", .pale, id: "home.after_all") { model.saysHome(network) }
        .disabled(model.isSayingHome)
    }
  }
}

private struct HomeProblem: View {
  let model: RoomsModel

  var body: some View {
    if let problem = model.homeProblem {
      Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.danger)
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityIdentifier("home.problem")
    }
  }
}

/// What is asked and said about the network. It has no name here: the server never reads one.
enum HomeWords {
  static func question(_ network: HouseNetwork) -> String {
    network.asks == .changed && network.passing != true
      ? "Is this your new home?" : "Is the server Mac at your home right now?"
  }
  static func yes(_ network: HouseNetwork) -> String {
    network.asks == .changed ? "Yes" : "Yes, this is home"
  }
  static func no(_ network: HouseNetwork) -> String {
    network.asks == .changed ? "No, just away" : "No, it is somewhere else"
  }

  static func facts(_ network: HouseNetwork, _ time: HouseTime) -> [String] {
    let since = time.since(network.since)
    var facts =
      network.asks == .changed
      ? ["The server has been on another network since \(since)."]
      : ["It has been \(way(network.link)) since \(since)."]
    if network.passing == true {
      facts.append(
        "This network does not say which one it is. So a yes counts until the connection breaks, and then I ask again."
      )
    } else if network.asks != .changed {
      facts.append(
        "I look for nothing on a network before you have said that it is your home. I ask once for each home."
      )
    }
    return facts
  }

  private static func way(_ link: HouseNetwork.Link) -> String {
    switch link {
    case .wifi: "on Wi-Fi"
    case .ethernet: "connected by cable"
    case .unknown: "connected"
    }
  }

  static let otherNetwork =
    "The server is on another network by now. Look again before you say yes."
  static let noWord = "No word came back. Look again in a moment."
  /// What the system says as it asks for the face.
  static let reason = "Say that the server is at your home"

  static func problem(_ error: any Error) -> String? {
    switch error {
    case HouseError.notSent: "Not sent: no way to the server."
    case HouseError.refused(.conflict): otherNetwork
    case HouseError.refused: "The server did not take it."
    // The owner has thought better of it.
    case WorkspaceError.notSigned: nil
    case is WorkspaceError: HouseWords.cannotSign
    default: noWord
    }
  }
}
