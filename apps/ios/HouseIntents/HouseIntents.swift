import AppIntents
import XinuShared

// The three of them run in the app, which has the key of this phone, and never in the extension that draws the widgets.
// A lamp and a scene need no face: that is what somebody in the room can do at the switch. A door is only for whoever has
// unlocked the phone, also for locking it.

extension AppIntent {
  /// Does it, and says how it ended. What only the owner may do goes on in the app, behind its lock.
  @MainActor
  fileprivate func ask(_ ask: HouseWish, of door: HouseDoor) async throws -> String {
    let said = await door.act(ask)
    switch said.end {
    case .done: return said.words
    case .failed: throw HouseTrouble(words: said.words)
    case .needsApp:
      try await continueInForeground("\(said.words)", alwaysConfirm: false)
      door.open(ask)
      return said.words
    }
  }
}

/// Switches one thing on or off. It is always told which of the two: what a widget shows may be old.
struct SetPartIntent: SetValueIntent {
  static let title: LocalizedStringResource = "Switch a Light or Plug"
  static let description = IntentDescription("Turns something at home on or off.")
  static let supportedModes: IntentModes = [.background, .foreground(.dynamic)]
  static let authenticationPolicy: IntentAuthenticationPolicy = .alwaysAllowed
  static let allowedExecutionTargets: IntentExecutionTargets = .main

  @Parameter(title: "Light or Plug") var part: SwitchEntity
  @Parameter(title: "On") var value: Bool

  @Dependency private var door: HouseDoor

  static var parameterSummary: some ParameterSummary { Summary("Set \(\.$part) to \(\.$value)") }

  init() {}
  init(on value: Bool) { self.value = value }
  init(_ part: SwitchEntity, on value: Bool = true) { (self.part, self.value) = (part, value) }

  @MainActor
  func perform() async throws -> some IntentResult & ProvidesDialog {
    let words = try await ask(.power(part.id, on: value), of: door)
    return .result(dialog: "\(words)")
  }
}

/// Locks a door. There is no intent that unlocks one.
struct LockPartIntent: AppIntent {
  static let title: LocalizedStringResource = "Lock a Door"
  static let description = IntentDescription(
    "Locks a door at home. Unlocking needs you in Xinu Bot.")
  static let supportedModes: IntentModes = [.background, .foreground(.dynamic)]
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication
  static let allowedExecutionTargets: IntentExecutionTargets = .main

  @Parameter(title: "Lock") var part: LockEntity

  @Dependency private var door: HouseDoor

  static var parameterSummary: some ParameterSummary { Summary("Lock \(\.$part)") }

  init() {}
  init(_ part: LockEntity) { self.part = part }

  @MainActor
  func perform() async throws -> some IntentResult & ProvidesDialog {
    let words = try await ask(.lock(part.id), of: door)
    return .result(dialog: "\(words)")
  }
}

struct RunSceneIntent: AppIntent {
  static let title: LocalizedStringResource = "Set a Scene"
  static let description = IntentDescription("Sets a scene that you saved in Rooms.")
  static let supportedModes: IntentModes = [.background, .foreground(.dynamic)]
  static let authenticationPolicy: IntentAuthenticationPolicy = .alwaysAllowed
  static let allowedExecutionTargets: IntentExecutionTargets = .main

  @Parameter(title: "Scene") var scene: SceneEntity

  @Dependency private var door: HouseDoor

  static var parameterSummary: some ParameterSummary { Summary("Set \(\.$scene)") }

  init() {}
  init(_ scene: SceneEntity) { self.scene = scene }

  @MainActor
  func perform() async throws -> some IntentResult & ProvidesDialog {
    let words = try await ask(.scene(scene.id), of: door)
    return .result(dialog: "\(words)")
  }
}
