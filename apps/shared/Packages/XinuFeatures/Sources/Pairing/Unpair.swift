import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// Ends the pairing and removes what it left here, after one question.
struct Unpair: View {
  let id: String
  /// Gives the devices that the owner has to answer for before this one goes.
  let leave: ([WhoseDevice]) async -> [OpenDevice]
  @State private var asks = false
  @State private var isBusy = false
  @State private var open: [OpenDevice] = []
  @State private var asksWhose = false
  /// So many things in the vault can be seen on this device alone. Nil: it is not known.
  @State private var onlyHere: Int?
  @Environment(Client.self) private var client: Client?

  var body: some View {
    WordButton(isBusy ? "One moment" : "Unpair this \(Compat.deviceWord)", .danger, id: id) {
      ask()
    }
    .frame(minHeight: Size.touch)
    .disabled(isBusy)
    .confirmationDialog(
      "Unpair and remove everything from this \(Compat.deviceWord)?", isPresented: $asks,
      titleVisibility: .visible
    ) {
      Button("Remove everything", role: .destructive) { go([]) }
      if onlyHere == nil { Button("Look again") { ask() } }
    } message: {
      Text(verbatim: Self.message(onlyHere: onlyHere))
    }
    .sheet(isPresented: $asksWhose) {
      WhosePage(devices: open, isBusy: isBusy, done: go) { asksWhose = false }.sheetLook()
    }
  }

  /// First what nobody would find out afterwards.
  static func message(onlyHere: Int?) -> String {
    let always =
      "What you have not sent yet is lost. Your bots and your talks stay on the Mac. If it cannot be reached now, remove this \(Compat.deviceWord) there too."
    guard let onlyHere else {
      return "\(VaultWords.notCounted(on: "this \(Compat.deviceWord)"))\n\n\(always)"
    }
    guard onlyHere > 0 else { return always }
    return
      "\(VaultWords.onlyHere(onlyHere)). \(VaultWords.afterRemoval(onlyHere))\n\n\(always)"
  }

  /// The question comes with what only this device can see. Where the Mac does not say it, it comes all the same.
  private func ask() {
    isBusy = true
    Task {
      onlyHere = await client?.seenOnlyHere()
      isBusy = false
      asks = true
    }
  }

  private func go(_ about: [WhoseDevice]) {
    isBusy = true
    Task {
      open = await leave(about)
      asksWhose = !open.isEmpty
      isBusy = false
    }
  }
}

/// No other device could ask about these once this one is gone, and what nobody answers for can never approve anything.
private struct WhosePage: View {
  let devices: [OpenDevice]
  let isBusy: Bool
  let done: ([WhoseDevice]) -> Void
  let cancel: () -> Void
  @State private var said: [DeviceId: WhoseDevice.Is] = [:]

  var body: some View {
    Steps {
      Hero(
        .app, state: .needs,
        title: Text(devices.count == 1 ? "Is this one yours?" : "Are these yours?"),
        line: Text(
          devices.count == 1
            ? "It came in lately. Once this \(Compat.deviceWord) is gone, nothing else can ask you."
            : "They came in lately. Once this \(Compat.deviceWord) is gone, nothing else can ask you."
        ))
      ForEach(devices) { device in card(device) }
    } buttons: {
      Pill("Unpair this \(Compat.deviceWord)", .danger, size: .large, id: "whose.unpair") {
        done(
          devices.compactMap { device in
            said[device.id].map { WhoseDevice(deviceId: device.id, is: $0) }
          })
      }
      .disabled(isBusy || devices.contains { said[$0.id] == nil })
      WordButton("Cancel", .ink, id: "whose.cancel", action: cancel).frame(minHeight: Size.touch)
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("whose")
  }

  private func card(_ device: OpenDevice) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      CardHead(Text(MarkedText.attributed("“\(device.name)”")), line: nil)
      row(device, .mine, "It is mine", nil)
      row(device, .notMe, "It is not mine", "It is removed, with all that came in through it.")
      row(device, .later, "I don’t know", "It can read and write, and approve nothing.")
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(Space.l).ground(.card)
  }

  private func row(
    _ device: OpenDevice, _ answer: WhoseDevice.Is, _ title: LocalizedStringKey,
    _ line: LocalizedStringKey?
  ) -> some View {
    AnswerRow(
      Text(title), line: line.map { Text($0) }, isPicked: said[device.id] == answer,
      id: "whose.\(answer.rawValue)"
    ) { said[device.id] = answer }
  }
}
