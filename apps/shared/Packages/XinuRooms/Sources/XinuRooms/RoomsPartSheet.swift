import Look
import SwiftUI
import XinuCompat
import XinuProtocol

/// One thing, held: what can be set on it, and why it is as it is.
public struct RoomsPartSheet: View {
  private let model: RoomsModel
  private let id: PartId

  public init(model: RoomsModel, id: PartId) {
    self.model = model
    self.id = id
  }

  public var body: some View {
    FittedSheet(id: "part") {
      HeldPart(model: model, id: id)
    } foot: { _ in
      Color.clear.frame(height: Space.l)
    }
  }
}

/// The opened thing, or why there is nothing to set.
struct HeldPart: View {
  let model: RoomsModel
  let id: PartId

  var body: some View {
    if let part = model.part(id) {
      PartView(model: model, part: part)
    } else {
      // A card names it still.
      Text(model.isKnown ? "It is no longer in Rooms." : "Rooms was not read yet.")
        .font(Letters.message).foregroundStyle(Tint.text2)
        .accessibilityIdentifier("part.gone")
    }
  }
}

struct PartView: View {
  let model: RoomsModel
  let part: HousePart

  var body: some View {
    let look = model.look(of: part)
    VStack(spacing: 0) {
      VStack(alignment: .leading, spacing: 0) {
        name.foregroundStyle(Tint.ink)
          .accessibilityAddTraits(.isHeader).accessibilityIdentifier("part.name")
        if let under { Text(verbatim: under).font(Letters.second).foregroundStyle(Tint.text2) }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.bottom, Space.page)
      if let camera = part.look {
        CameraView(model: model, part: part, camera: camera, look: look)
      } else {
        controls(look)
      }
      Text(verbatim: model.line(of: part)).font(Letters.second).foregroundStyle(Tint.text2)
        .multilineTextAlignment(.center)
        .padding(.top, Space.l)
        .accessibilityIdentifier("part.line")
      if !part.answers {
        CheckAgain(model: model, part: part).padding(.top, Space.l)
      } else if let safer = part.safer {
        Pill(LocalizedStringKey(safer.words), size: .large, id: "part.safer") {
          model.act(part.id, safer.setting)
        }
        .disabled(look.isWaiting).padding(.top, Space.l)
      }
    }
  }

  @ViewBuilder private var name: some View {
    let name = Text(verbatim: part.name)
    if Compat.isPhone { name.titleLetters() } else { name.font(Letters.question) }
  }

  /// "Bedroom · 21.5° now"
  var under: String? {
    let now =
      part.target == nil || !part.answers
      ? nil : part.temperature.map { "\(HouseWords.degrees($0)) now" }
    let words = [model.roomName(of: part), now].compactMap(\.self)
    return words.isEmpty ? nil : words.joined(separator: " · ")
  }

  @ViewBuilder private func controls(_ look: TileLook) -> some View {
    if !part.answers || part.isGuarded {
      KindDisc(look.symbol, look.look, isWaiting: look.isWaiting, place: .sheet)
    } else if part.isSpeaker {
      SpeakerControls(model: model, part: part)
    } else if hasLevel || hasPlace || part.target != nil {
      VStack(spacing: Space.m) {
        if hasLevel { level }
        if hasPlace { cover }
        if part.moves(.target), let target = part.target {
          DegreesPicker(model: model, part: part, told: target)
        }
        if part.moves(.white) { lights(LampLight.whites) }
        if part.moves(.colour) { lights(LampLight.colours) }
      }
    } else {
      VStack(spacing: Space.page) {
        KindDisc(look.symbol, look.look, isWaiting: look.isWaiting, place: .sheet)
        if let volume = part.volume, part.isPlaying {
          bar(volume, "Volume") { set(.media, .object(["volume": .integer(Int64($0))])) }
        }
        if let flip {
          Pill(LocalizedStringKey(flip.words), size: .large, id: "part.flip", action: flip.act)
        }
      }
    }
  }

  /// The button does what stands on it, also when it is touched twice.
  var flip: (words: String, act: () -> Void)? {
    guard let flip = part.flip, let words = HouseWords.act(flip) else { return nil }
    return (words, { model.act(part.id, flip) })
  }

  /// A bar at its end says "Closed", and that is said of nothing whose position is not known.
  private var hasPlace: Bool { part.moves(.cover) && part.position != nil }
  /// Nor is one shown at "Off" for a lamp that is on and does not say how bright.
  private var hasLevel: Bool {
    part.moves(.level) && (part.level != nil || part.isPowered == false)
  }

  // MARK: A level

  private var level: some View {
    let isOff = part.isPowered == false
    let asked = model.doing(part.id)
    let shown =
      switch asked?.ability {
      case .level: asked?.value.whole ?? 0
      case .power: asked?.value.word == "off" ? 0 : part.level ?? 100
      default: isOff ? 0 : part.level ?? 0
      }
    return bar(shown, "Brightness") {
      $0 == 0 && part.moves(.power)
        ? set(.power, .string("off")) : set(.level, .integer(Int64($0)))
    }
  }

  private var cover: some View {
    let asked = model.doing(part.id).flatMap { $0.ability == .cover ? $0.value.whole : nil }
    return VStack(spacing: Space.m) {
      LevelBar(asked ?? part.position ?? 0, name: Text("Open"), zero: "Closed", id: "part.level") {
        set(.cover, .integer(Int64($0)))
      }
      if part.isMoving || asked != nil {
        Pill("Stop", .pale, id: "part.stop") { set(.cover, .string("stop")) }
      }
    }
  }

  private func bar(
    _ level: Int, _ name: LocalizedStringKey, _ pick: @escaping (Int) -> Void
  ) -> some View {
    LevelBar(level, name: Text(name), id: "part.level", pick: pick)
  }

  // MARK: A colour

  private func lights(_ lights: [LampLight]) -> some View {
    LightRow(lights, picked: lights.first { isPicked($0.setting) }) { light in
      set(light.setting.ability, light.setting.value)
    }
  }

  private func isPicked(_ setting: HouseSetting) -> Bool {
    if let asked = model.doing(part.id), [.white, .colour].contains(asked.ability) {
      return asked == setting
    }
    guard part.isPowered != false, LampLight(part)?.setting.ability == setting.ability else {
      return false
    }
    return part.told(setting.ability).map(setting.isMet) ?? false
  }

  private func set(_ ability: HouseAbility, _ value: JSONValue) {
    model.act(part.id, HouseSetting(ability: ability, value: value))
  }
}

/// Several steps are one wish: it goes out when the finger rests.
private struct DegreesPicker: View {
  let model: RoomsModel
  let part: HousePart
  let told: Int
  @State private var wanted: Int?

  var body: some View {
    let asked = model.doing(part.id).flatMap { $0.ability == .target ? $0.value.whole : nil }
    let shown = wanted ?? asked ?? told
    NumberSteps(HouseWords.degrees(shown), name: Text("Set to"), id: "part.degrees") { by in
      let limits = (part.limits.min ?? Self.least)...(part.limits.max ?? Self.most)
      wanted = min(limits.upperBound, max(limits.lowerBound, shown + by * Self.step))
    }
    .sensoryFeedback(.selection, trigger: wanted)
    .task(id: wanted) {
      guard wanted != nil, (try? await Task.sleep(for: Self.rest)) != nil else { return }
      send()
    }
    .onDisappear(perform: send)
  }

  private func send() {
    guard let wanted else { return }
    self.wanted = nil
    model.act(part.id, HouseSetting(ability: .target, value: .integer(Int64(wanted))))
  }

  /// In tenths of a degree. Outside the limits it would need a signature, and there is none here.
  private static let step = 5
  private static let least = 160
  private static let most = 250
  private static let rest: Duration = .milliseconds(700)
}
