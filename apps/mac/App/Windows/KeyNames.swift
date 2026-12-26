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

  init(_ said: [SecretLabel] = []) {
    labels = Dictionary(said.map { ($0.name, $0.label) }, uniquingKeysWith: { first, _ in first })
  }

  /// Nil when nobody says what it is for.
  func purpose(of name: String) -> String? {
    if let label = labels[name] { return label }
    let parts = name.split(separator: ".").map(String.init)
    return switch SecretName(name) {
    case .push: SecretForm.Kind.push.rawValue
    case .backup: "Key of the backups"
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
      default: "A key"
      }
    guard let changed = secret.changed else { return what }
    return "\(what), saved \(changed.formatted(date: .abbreviated, time: .omitted))"
  }
}
