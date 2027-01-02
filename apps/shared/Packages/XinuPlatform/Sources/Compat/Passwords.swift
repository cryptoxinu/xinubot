import AuthenticationServices
import Foundation

/// One login that the owner chose in the app Passwords and sent here. It is in memory only.
public struct BroughtLogin: Equatable, Sendable, Identifiable {
  public let id: Int
  public let title: String
  public let site: URL?
  public let user: String
  public let password: String
  /// A link for one-time codes, as the vault takes it.
  public let seed: String?

  public init(
    id: Int, title: String, site: URL?, user: String, password: String, seed: String? = nil
  ) {
    self.id = id
    self.title = title
    self.site = site
    self.user = user
    self.password = password
    self.seed = seed
  }
}

/// What the app Passwords hands over with "Export Data to Another App" (L52b). The system asks the owner, and gives only
/// what they chose there. No file is read, and nothing asks Passwords by itself.
public enum PasswordsTransfer {
  /// The activity with which the system opens the app.
  public static let activity = ASCredentialExchangeActivity

  /// `leftOut`: how many entries are no login with a password, like a passkey. They are dropped unread.
  public struct Brought: Equatable, Sendable {
    public let logins: [BroughtLogin]
    public let leftOut: Int
  }

  /// Nil when the activity carries no transfer.
  @MainActor public static func take(_ activity: NSUserActivity) async throws -> Brought? {
    guard let token = activity.userInfo?[ASCredentialImportToken] as? UUID else { return nil }
    return sorted(try await ASCredentialImportManager().importCredentials(token: token))
  }

  static func sorted(_ data: ASExportedCredentialData) -> Brought {
    let items = data.accounts.flatMap(\.items)
    let logins = items.enumerated().compactMap { login($0.offset, $0.element) }
    return Brought(logins: logins, leftOut: items.count - logins.count)
  }

  private static func login(_ id: Int, _ item: ASImportableItem) -> BroughtLogin? {
    var (user, password, seed): (String, String, String?) = ("", "", nil)
    for credential in item.credentials {
      switch credential {
      case .basicAuthentication(let its):
        user = its.userName?.value ?? user
        password = its.password?.value ?? password
      case .totp(let its): seed = link(its)
      default: break
      }
    }
    guard !password.isEmpty else { return nil }
    return BroughtLogin(
      id: id, title: item.title, site: item.scope?.urls.first, user: user, password: password,
      seed: seed)
  }

  private static func link(_ code: ASImportableCredential.TOTP) -> String {
    var link = URLComponents()
    (link.scheme, link.host, link.path) = ("otpauth", "totp", "/code")
    link.queryItems = [
      URLQueryItem(name: "secret", value: base32(code.secret)),
      URLQueryItem(name: "algorithm", value: code.algorithm.rawValue.uppercased()),
      URLQueryItem(name: "digits", value: String(code.digits)),
      URLQueryItem(name: "period", value: String(code.period)),
    ]
    return link.string ?? ""
  }

  /// RFC 4648 without the signs that fill up its end.
  static func base32(_ data: Data) -> String {
    let signs = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567")
    var (text, buffer, bits) = ("", 0, 0)
    for byte in data {
      buffer = (buffer << 8 | Int(byte)) & 0xFFFF
      bits += 8
      while bits >= 5 {
        bits -= 5
        text.append(signs[buffer >> bits & 31])
      }
    }
    if bits > 0 { text.append(signs[buffer << (5 - bits) & 31]) }
    return text
  }
}
