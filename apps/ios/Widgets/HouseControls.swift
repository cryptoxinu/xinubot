import AppIntents
import SwiftUI
import WidgetKit
import XinuShared

/// One thing of the house in Control Centre, on the lock screen or on the action button.
struct PartControl: ControlWidget {
  var body: some ControlWidgetConfiguration {
    AppIntentControlConfiguration(kind: "house.part", provider: PartControlProvider()) { shown in
      ControlWidgetToggle(isOn: shown.isOn, action: SetPartIntent(shown.part, on: shown.isOn)) {
        Label(shown.part.name, systemImage: shown.symbol)
      } valueLabel: { isOn in
        Text(shown.trouble ?? (isOn ? "On" : "Off"))
      }
    }
    .displayName("Light or Plug")
    .description("Turns one thing at home on or off.")
    .promptsForUserConfiguration()
  }
}

struct PartControlChoice: ControlConfigurationIntent {
  static let title: LocalizedStringResource = "Light or Plug"
  @Parameter(title: "Light or Plug") var part: SwitchEntity?
  init() {}
}

struct PartControlProvider: AppIntentControlValueProvider {
  struct Value {
    let part: SwitchEntity
    let symbol: String
    let isOn: Bool
    let trouble: String?
  }

  func previewValue(configuration: PartControlChoice) -> Value {
    Value(
      part: configuration.part ?? .example, symbol: "lightbulb", isOn: false, trouble: nil)
  }

  func currentValue(configuration: PartControlChoice) async throws -> Value {
    let house = SharedFolder.standard?.read(ShownHouse.self, of: .house)?.content
    guard let chosen = configuration.part else { return previewValue(configuration: configuration) }
    let now = house?.parts.first { $0.id == chosen.id }
    return Value(
      part: now.map(SwitchEntity.init) ?? chosen, symbol: now?.symbol ?? "lightbulb",
      isOn: now?.isOn ?? false, trouble: house?.said(of: chosen.id, at: .now)?.words)
  }
}

/// Locks one door. It says nothing of whether it is locked: only the lock knows, and only the app asks it.
struct LockControl: ControlWidget {
  var body: some ControlWidgetConfiguration {
    AppIntentControlConfiguration(kind: "house.lock", intent: LockControlChoice.self) { choice in
      let part = choice.part ?? .example
      ControlWidgetButton(action: LockPartIntent(part)) {
        Label("Lock \(part.name)", systemImage: "lock")
      }
    }
    .displayName("Lock a Door")
    .description("Locks one door at home. It never unlocks.")
    .promptsForUserConfiguration()
  }
}

struct LockControlChoice: ControlConfigurationIntent {
  static let title: LocalizedStringResource = "Lock"
  @Parameter(title: "Lock") var part: LockEntity?
  init() {}
}

struct SceneControl: ControlWidget {
  var body: some ControlWidgetConfiguration {
    AppIntentControlConfiguration(kind: "house.scene", intent: SceneControlChoice.self) { choice in
      let scene = choice.scene ?? .example
      ControlWidgetButton(action: RunSceneIntent(scene)) {
        Label(scene.name, systemImage: "sparkles")
      }
    }
    .displayName("Scene")
    .description("Sets one scene that you saved in Rooms.")
    .promptsForUserConfiguration()
  }
}

struct SceneControlChoice: ControlConfigurationIntent {
  static let title: LocalizedStringResource = "Scene"
  @Parameter(title: "Scene") var scene: SceneEntity?
  init() {}
}

/// Before the owner has chosen one. Nothing has these ids, so a tap finds nothing.
extension SwitchEntity {
  fileprivate static let example = SwitchEntity(
    ShownHouse.Part(id: "", name: "Light", symbol: "lightbulb", act: .switches))
}
extension LockEntity {
  fileprivate static let example = LockEntity(
    ShownHouse.Part(id: "", name: "the door", symbol: "lock", act: .locks))
}
extension SceneEntity {
  fileprivate static let example = SceneEntity(ShownHouse.Scene(id: "", name: "Scene"))
}
