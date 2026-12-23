import XinuProtocol

/// One condition for a safe installation, and what to do while it is not met. Xinu Host changes no account itself.
public struct SetupStep: Sendable, Equatable, Identifiable {
  public let id: String
  public let title: String
  public let isDone: Bool
  /// What to do. Empty when it is done.
  public let sentence: String
}

/// The checks of the Mac that stand in the setup, in the order in which an owner does them.
private let postureSteps = [
  ("own_account", "Xinu Bot has a standard account of its own"),
  ("home_folder", "Its home folder is private"),
  ("admins", "You know who may administer this Mac"),
  ("group_write", "Nobody else can change Xinu Host"),
  ("browser", "Nobody else can change its browser"),
]

public func setupSteps(_ i: HealthInputs, startsAtLogin: Bool) -> [SetupStep] {
  let checked = postureSteps.map { check, title in
    let finding = i.posture.first { $0.check == check }
    return SetupStep(
      id: check, title: title, isDone: finding?.state == .ok,
      sentence: finding?.sentence ?? "This was not looked at yet.")
  }
  let login = SetupStep(
    id: "login", title: "Xinu Host opens when this account logs in", isDone: startsAtLogin,
    sentence: startsAtLogin
      ? "" : "Allow Xinu Host in System Settings, General, Login Items & Extensions.")
  let row = addressRow(i)
  let isReachable = i.address.name != nil
  return checked + [
    login,
    SetupStep(
      id: "address", title: "Your phone can reach this Mac", isDone: isReachable,
      sentence: isReachable ? "" : row.sentence),
  ]
}
