import Foundation
import HelperCore
import XinuProtocol

/// What the stored keys are for, in the words of the app. The name under which a key lies in the Keychain says nothing
/// to the owner, so no window shows it.
struct KeyNames: Equatable {
  /// Keys that belong to no sign-in: those of the searches of the web.
  private static let searches = [
    "tavily": "Tavily", "exa": "Exa", "xai-search": "xAI search",
  ]
  /// As the daemon knows them. Without a daemon this is empty, and the words below are enough.
  private let labels: [String: String]
  /// The daemon has answered, so what it did not name is not there.
  let isAnswered: Bool

  init(_ said: [SecretLabel]? = nil) {
    isAnswered = said != nil
    labels = Dictionary(
      (said ?? []).map { ($0.name, $0.label) }, uniquingKeysWith: { first, _ in first })
  }

  /// The connections of the owner, whether a key of theirs is stored or not. Their inner names stand nowhere in the app,
  /// so they are chosen and never typed.
  var connections: [SecretForm.Company] {
    let start = "connector."
    return labels.filter { $0.key.hasPrefix(start) }
      .map { SecretForm.Company(name: String($0.key.dropFirst(start.count)), title: $0.value) }
      .sorted { ($0.title, $0.name) < ($1.title, $1.name) }
  }

  /// Nil when nobody says what it is for.
  func purpose(of name: String) -> String? {
    if let label = labels[name] { return label }
    let parts = name.split(separator: ".").map(String.init)
    return switch SecretName(name) {
    case .push: SecretForm.Kind.push.rawValue
    case .backup: "Key of the backups"
    case .incoming: "Key of a copy that comes back"
    case .errands: "Key of the web forms"
    case .hook: "Door for webhooks from \(parts[1])"
    case .site: labels["site.\(parts[1])"].map { "Sign-in at \($0)" }
    case .provider where parts.count == 2:
      SecretForm.companies.first { $0.name == parts[1] }.map { "\($0.title) key" }
        ?? Self.searches[parts[1]].map { "\($0) key" }
    default: nil
    }
  }

  /// The words of its row, which are never empty.
  func title(of secret: StoredSecret) -> String {
    if let purpose = purpose(of: secret.name) { return purpose }
    let what =
      switch SecretName(secret.name) {
      case .provider: "A key of a model"
      case .connector: "A key of a connection"
      case .mcp: "A key of a tool server"
      case .site: "A sign-in at a website"
      case .system: "A key of a system"
      default: "A key"
      }
    guard let changed = secret.changed else { return what }
    return "\(what), saved \(changed.formatted(date: .abbreviated, time: .omitted))"
  }
}
