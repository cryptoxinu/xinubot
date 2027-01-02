import XinuProtocol

/// One condition for a safe installation, and what to do while it is not met. Xinu Host changes no account itself.
public struct SetupStep: Sendable, Equatable, Identifiable {
  public enum State: Sendable {
    case done
    /// The owner did their part, and this account cannot see whether it works.
    case unverified
    case open
  }
  public let id: String
  public let title: String
  public let state: State
  /// What to do, or what is not known. Empty when it is done.
  public let sentence: String
  public var isDone: Bool { state == .done }
  /// Its button stays when it is done, as there is more to choose there.
  public var isAlwaysOpen: Bool { id == "address" || id == "permissions" }
}

/// The checks of the Mac that stand in the setup, in the order in which an owner does them.
private let postureSteps = [
  ("own_account", "Xinu Bot has a standard account of its own"),
  ("home_folder", "Its home folder is private"),
  ("admins", "You know who may administer this Mac"),
  ("group_write", "App ownership checked"),
  ("browser", "Chrome ownership checked"),
]

/// They say the same as Health, as both read the same rows.
public func setupSteps(_ i: HealthInputs, startsAtLogin: Bool) -> [SetupStep] {
  let checked = postureSteps.map { check, title in
    let finding = i.posture.first { $0.check == check }
    return SetupStep(
      id: check, title: title, state: finding?.state == .ok ? .done : .open,
      sentence: finding?.sentence ?? "This was not looked at yet.")
  }
  let login = SetupStep(
    id: "login", title: "Xinu Host opens when this account logs in",
    state: startsAtLogin ? .done : .open,
    sentence: startsAtLogin
      ? "" : "Allow Xinu Host in System Settings, General, Login Items & Extensions.")
  let missing = i.permissions.filter {
    $0.switchOn && $0.permission != .ok && $0.permission != .notNeeded
  }
  let permissions = SetupStep(
    id: "permissions", title: "macOS allows what you switched on",
    state: missing.isEmpty && !i.permissions.isEmpty ? .done : .open,
    sentence: i.permissions.isEmpty
      ? "This was not looked at yet."
      : missing.isEmpty
        ? "" : "Still missing: \(missing.map { namespaceTitle($0.name) }.joined(separator: ", ")).")
  let address = addressRow(i)
  let way: SetupStep.State =
    switch address.state {
    case "ok": .done
    case "entered": .unverified
    default: .open
    }
  let service = daemonRow(i.daemon)
  let isServing = i.daemon == .running
  // On the computer of another person there are none to give (R-250).
  return checked + [login] + (i.operatorName == nil ? [permissions] : []) + [
    SetupStep(
      id: "address",
      title: i.link == nil
        ? "Your private network leads to this Mac" : "Your devices can reach this Mac",
      state: way,
      sentence: way == .done ? "" : address.sentence),
    SetupStep(
      id: "running", title: "Xinu Bot runs", state: isServing ? .done : .open,
      sentence: isServing ? "" : service.sentence),
  ]
}

/// The one line above the steps. "All Set" only when nothing is open and nothing is unverified.
public func setupHeadline(_ steps: [SetupStep]?) -> String {
  guard let steps else { return "Checking…" }
  let open = steps.count { $0.state == .open }
  if open > 0 { return "\(open) Left" }
  return steps.allSatisfy(\.isDone) ? "All Set" : "Nothing Left to Do, Connection Unverified"
}
