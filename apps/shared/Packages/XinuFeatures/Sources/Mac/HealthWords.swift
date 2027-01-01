import XinuProtocol

/// A part of the Mac in plain words: what it is for the owner, whether it works, and where it is put right.
struct HealthLine: Identifiable, Equatable {
  let id: String
  let title: String
  let line: String?
  let isFine: Bool
  /// How the Mac is set or fed could not be found out. That is no fault, and nothing that works either.
  let isOpen: Bool
  /// Only somebody at the Mac can help.
  let needsMac: Bool

  /// `host`: who runs the computer, when it is not the owner. Only they can help there.
  init(_ part: HealthComponent, host: String? = nil) {
    let (group, name) = Self.split(part.component)
    id = part.component
    // A new version that is still being watched works.
    isFine =
      ["ok", "ready", "not_needed", "trial"].contains(part.state)
      || (part.component == "volume" && part.state == "open")
    isOpen = group == "host" && !name.isEmpty && part.state == "unknown"
    needsMac =
      !isFine && ["disk", "host", "helper", "permission", "posture", "volume"].contains(group)
    title =
      part.title ?? (host == nil ? nil : Self.namesThere[part.component])
      ?? Self.names[part.component] ?? Self.title(group, name, isFine)
    // How far the reading of new messages is behind is worth knowing also when nothing is wrong.
    line = isFine ? (group == "reading" ? part.detail : nil) : Self.sentence(part, group, host)
  }

  /// `permission.mail` names a permission; `models/anthropic` a part of a part.
  private static func split(_ component: String) -> (group: String, name: String) {
    let parts = component.split(maxSplits: 1) { $0 == "." || $0 == "/" }.map(String.init)
    return (parts.first ?? component, parts.count > 1 ? parts[1] : "")
  }

  private static let names = [
    "store": "What your bots remember", "helper": "Xinu Host", "host": "Xinu Host",
    "models": "The models", "model-control": "Which model answers", "agent-loop": "Your bots",
    "codex-plan": "Your ChatGPT plan", "antigravity-plan": "Your Google plan",
    "claude-plan": "Your Claude plan", "bots": "Your bots’ homes", "core-tools": "Their tools",
    "core-shell": "Commands on your Mac", "skills": "What they learned", "web": "Reading the web",
    "policy": "Your rules", "engine": "Their work", "views": "What they draw for you",
    "gateway": "This connection", "push": "Notices to your phone",
    "push.key": "The key for notices", "audit": "The log of what was done",
    "volume": "Where your data lies",
    "disk": "Room on your Mac", "pairing": "Adding a device", "update": "Its version",
    "posture.filevault": "The encryption of its disk",
    "posture.sip": "The protection of macOS itself", "posture.firewall": "Its firewall",
    "posture.screen_lock": "Its screen lock", "posture.auto_login": "Logging in by itself",
    "posture.remote_login": "Logging in from outside",
    "posture.own_account": "The account it runs in",
    "posture.admins": "Who may administer it",
    "posture.public_route": "Whether the internet can reach it",
    "posture.browser": "Who can change its browser",
    "posture.automatic_restarts": "Restarts by macOS",
    "documents": "Reading documents", "models/order": "Which model answers",
    "home": "The files of your bots", "purge": "Removing what you deleted",
    "vault": "Your passwords and keys", "vault_reader": "Finding passwords in what you write",
    "host_memory": "Memory of your Mac", "engine.hook": "What follows an action",
    "quota.files": "Room for files", "quota.browser": "Room for the browser",
    "quota.logs": "Room for its logs",
  ]

  private static let namesThere = [
    "core-shell": "Commands on its computer", "disk": "Room for your bot",
    "host_memory": "Memory of its computer",
  ]

  private static func title(_ group: String, _ name: String, _ isFine: Bool) -> String {
    let words = name.replacing("_", with: " ").replacing("-", with: " ").firstUpper
    switch group {
    case "permission": return "\(isFine ? "May use" : "May not use") \(words)"
    case "posture": return words
    case "dates": return "Dates of \(words)"
    case "job": return "Regular work: \(words.replacing(".", with: " "))"
    // The rest names the sign-in or the model, and the line says it.
    case "models": return SpendingWords.provider(String(name.prefix { $0 != "/" && $0 != "#" }))
    default:
      return (name.isEmpty ? group : "\(group) \(name)").replacing("-", with: " ").replacing(
        "_", with: " "
      ).firstUpper
    }
  }

  private static func sentence(_ part: HealthComponent, _ group: String, _ host: String?)
    -> String
  {
    if let detail = part.detail, !detail.isEmpty { return detail }
    if let host, ["permission", "host", "posture", "volume"].contains(group),
      !(group == "posture" && part.state == "unknown")
    {
      return "Something is to be done at the computer. \(host) can do it."
    }
    switch (group, part.state) {
    case ("permission", "missing"):
      return "macOS does not allow it. Switch it on in the settings of your Mac."
    case ("permission", _): return "macOS has not been asked for it yet."
    case ("host", _): return "Xinu Host did not answer. Open it on your Mac."
    case ("posture", "unknown"): return "It could not be looked at."
    case _ where part.component == "posture.automatic_restarts":
      return
        "macOS may restart this Mac for an update, and your bots then wait until somebody logs in there. Switch it off in System Settings, under General and Software Update."
    case ("posture", _): return "It is not as it should be. Xinu Host on your Mac says what to do."
    case ("volume", _): return "It is not open. Xinu Host on your Mac says what to do."
    case (_, "starting"): return "It is starting."
    default: return "It is off right now. The rest works."
    }
  }
}
