import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync
import XinuWords

/// "Add your own relay". Nobody needs one. It is done when the Mac and this device have both used it once (rule 22).
struct OwnRelayPage: View {
  let workspace: Workspace
  let stage: Stage
  @State private var address = ""
  @State private var day = ""
  /// Whether this device got through over it. Nil while that is tried.
  @State private var leads: Bool?
  @State private var tries = 0

  private static let steps = URL(string: "https://github.com/cryptoxinu/xinubot/tree/main/relay")!

  private var connection: Connection { workspace.connection }
  private var relay: LinkRelay? { connection.view?.relay(.own) }

  var body: some View {
    SidePage("Your own relay", id: "relay") {
      if connection.view == nil {
        // Whether there is one is not known yet, so nothing is offered.
        Hero(
          .app, state: .waiting, title: Text("Not known yet"),
          line: Text("Your Mac says it as soon as it is connected."))
      } else {
        VStack(alignment: .leading, spacing: Space.l) {
          if let relay { present(relay) } else { offer }
          entry
        }
        .padding(.horizontal, Space.page)
      }
    } buttons: {
      if connection.view != nil {
        Pill(
          relay == nil ? "Use this relay" : "Save the change", size: .large, id: "relay.save",
          action: save
        )
        .disabled(isWrong)
        if relay != nil {
          Pill("Stop using it", .danger, size: .large, id: "relay.remove") { sign(nil, nil) }
        }
      }
    }
    .onAppear(perform: fill)
    .onChange(of: relay) { fill() }
  }

  // MARK: Before there is one

  private var offer: some View {
    VStack(alignment: .leading, spacing: Space.l) {
      Hero(
        .app, title: Text("A relay of your own"),
        line: Text("You do not need one. It takes over by itself when the free relay is down."))
      Facts {
        FactRow(Text("Costs")) {
          Text(
            "About $1 a month, and 5 cents for each GB. It stops at $1 of traffic, and you can allow more."
          )
        }
        FactRow(Text("Sees")) {
          Text(
            "When your devices and your Mac connect, from which internet addresses, and how much they send. No content."
          )
        }
        FactRow(Text("First")) {
          VStack(alignment: .leading, spacing: Space.s) {
            Text("Start it at Railway, or on any server with Docker. That takes about ten minutes.")
            WordButton("Open the steps", .ink, id: "relay.steps") {
              Task { _ = await workspace.browse(Self.steps) }
            }
          }
        }
        hostKey
      }
    }
  }

  /// The relay admits the Macs that this setting names. After a restore the key is a new one.
  @ViewBuilder private var hostKey: some View {
    if let key = connection.hostKey {
      FactRow(Text("Its setting HOST_KEYS")) {
        VStack(alignment: .leading, spacing: Space.s) {
          Text(verbatim: key).exactly().textSelection(.enabled)
          WordButton("Copy", .ink, id: "relay.copy") { Compat.copy(key) }
        }
      }
    }
  }

  // MARK: How it is doing

  private func present(_ relay: LinkRelay) -> some View {
    let isOn = connection.view?.ownOn == true
    return VStack(alignment: .leading, spacing: Space.l) {
      Hero(
        .app, state: isOn && leads == true ? .done : .waiting,
        title: Text(isOn && leads == true ? "Both ends have used it" : "Being tried"),
        line: Text(verbatim: relay.url).exactly())
      Facts {
        FactRow(Text("Your Mac")) {
          Text(verbatim: isOn ? "It is there" : connection.view?.ownLine ?? "")
        }
        FactRow(Text("This \(Compat.deviceWord)")) {
          switch leads {
          case nil: Text("Trying it")
          case true?: Text("It gets through")
          case false?:
            VStack(alignment: .leading, spacing: Space.s) {
              Text("It does not get through")
              WordButton("Try again", .ink, id: "relay.again") { tries += 1 }
            }
          }
        }
        hostKey
      }
    }
    .task(id: "\(relay.url) \(isOn) \(tries)") {
      leads = nil
      // It knows this device only after the Mac was there and gave it the list.
      guard isOn else { return }
      let answer = await connection.leads(over: .own)
      if !Task.isCancelled { leads = answer }
    }
  }

  // MARK: The address

  private var entry: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text("Its address").font(Letters.second.semibold).foregroundStyle(Tint.ink)
      TextField("https://relay.example", text: $address).autocorrectionDisabled()
        .entryLook().accessibilityLabel("Its address").accessibilityIdentifier("relay.address")
      Text("The day of the month when its bill comes, if you want to see it in Dates")
        .font(Letters.second).foregroundStyle(Tint.text2)
      TextField("12", text: $day).entryLook()
        .accessibilityLabel("The day of its bill").accessibilityIdentifier("relay.day")
      if !address.isEmpty, WayWords.address(address) == nil {
        note("That is no address of a relay. It is https:// and a name.")
      } else if WayWords.day(day) == nil {
        note("A day is a number from 1 to 31.")
      }
    }
  }

  private func note(_ words: LocalizedStringKey) -> some View {
    Text(words).font(Letters.second).foregroundStyle(Tint.ink)
      .accessibilityIdentifier("relay.problem")
  }

  private var isWrong: Bool {
    guard let url = WayWords.address(address), let day = WayWords.day(day) else {
      return true
    }
    return url == relay?.url && day == connection.view?.billDay
  }

  private func fill() {
    address = relay?.url ?? ""
    day = connection.view?.billDay.map(String.init) ?? ""
  }

  private func save() {
    guard let url = WayWords.address(address), let day = WayWords.day(day) else {
      return
    }
    sign(url, day)
  }

  /// The sheet shows it and asks for the face. The event of the daemon brings the new state here.
  private func sign(_ url: String?, _ day: Int?) {
    let body = OwnerLinkRelay(
      expiresAt: 0, epoch: 0, deviceId: "", nonce: "", url: url, billDay: day)
    Task { await stage.perform(.sign(.owner(.linkRelay(body))), card: nil) }
  }
}
