import Look
import SwiftUI
import XinuProtocol

/// A camera, held: its picture during a look, the button for one, and what is switched on. A tap is one look.
struct CameraView: View {
  private let model: RoomsModel
  private let part: HousePart
  private let camera: HouseLookable
  private let look: TileLook
  @State private var looking: CameraLook
  @Environment(\.scenePhase) private var phase

  init(model: RoomsModel, part: HousePart, camera: HouseLookable, look: TileLook) {
    self.model = model
    self.part = part
    self.camera = camera
    self.look = look
    _looking = State(initialValue: CameraLook(host: model.host))
  }

  var body: some View {
    VStack(spacing: Space.page) {
      screen
      if case .over(let words) = looking.state {
        Text(verbatim: words).font(Letters.second).foregroundStyle(Tint.text2)
          .multilineTextAlignment(.center).accessibilityIdentifier("camera.over")
      }
      if camera.picture { button } else { switchOn }
      if camera.picture, model.signs != nil { switches }
    }
    .onDisappear { looking.end() }
    // The system takes a picture of an app that goes behind, and nothing of the camera is to be on it.
    .onChange(of: phase) { _, phase in
      if phase != .active { looking.end() }
    }
  }

  @ViewBuilder private var screen: some View {
    if let picture = looking.picture {
      Image(picture, scale: 1, label: Text("Live picture of \(part.name)"))
        .resizable().scaledToFit()
        .clipShape(.rect(cornerRadius: Corner.screen))
        .accessibilityIdentifier("camera.picture")
    } else {
      KindDisc(look.symbol, look.look, isWaiting: looking.state == .opening, place: .sheet)
    }
  }

  @ViewBuilder private var button: some View {
    if looking.isOn {
      Pill("Stop", .pale, size: .large, id: "camera.stop") { looking.end() }
    } else {
      Pill("Look", size: .large, id: "camera.look") { looking.begin(part) }
        .disabled(!part.answers)
    }
  }

  @ViewBuilder private var switchOn: some View {
    if model.signs != nil {
      Pill("Switch on the picture", size: .large, id: "camera.picture.on") { sign(picture: true) }
    }
  }

  /// Each leads to a sheet of its own.
  private var switches: some View {
    VStack(spacing: Space.m) {
      if camera.silent != true {
        QuietAction(
          to: camera.sound ? Text("Switch off the sound") : Text("Switch on the sound"),
          id: "camera.sound"
        ) { sign(sound: !camera.sound) }
      }
      QuietAction(to: Text("Switch off the picture"), id: "camera.picture.off") {
        sign(picture: false)
      }
    }
  }

  private func sign(picture on: Bool) {
    model.signs?(
      .houseCamera(
        OwnerHouseCamera(
          expiresAt: 0, epoch: 0, deviceId: "", nonce: "", part: part.id, name: part.name, on: on)))
  }
  private func sign(sound on: Bool) {
    model.signs?(
      .houseCameraSound(
        OwnerHouseCameraSound(
          expiresAt: 0, epoch: 0, deviceId: "", nonce: "", part: part.id, name: part.name, on: on)))
  }
}
