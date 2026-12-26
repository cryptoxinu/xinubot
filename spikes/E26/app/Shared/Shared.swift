import CryptoKit
import Foundation

/// What the app and its extension both see. The notes hold no code, no key, and no name of a device or a network.
enum Shared {
  private static var store: UserDefaults {
    let group = Bundle.main.object(forInfoDictionaryKey: "E26Group") as? String
    return UserDefaults(suiteName: group) ?? .standard
  }

  static var notes: [String] {
    get { store.stringArray(forKey: "notes") ?? [] }
    set { store.set(newValue, forKey: "notes") }
  }

  static var desk: String {
    get { store.string(forKey: "desk") ?? "" }
    set { store.set(newValue, forKey: "desk") }
  }

  static func note(_ what: String) {
    let now = Date.now.formatted(
      .dateTime.hour().minute().second().secondFraction(.fractional(1)))
    notes.append("\(now)  \(what)")
  }
}

/// The Mac of this test, as `desk.ts` names it: its address, and after the `#` the key that seals the code.
struct Desk {
  enum Failure: Error { case noDesk, notAdded }

  private let url: URL
  private let key: SymmetricKey

  init(_ line: String) throws {
    var parts = URLComponents(string: line.trimmingCharacters(in: .whitespacesAndNewlines))
    let bytes = parts?.fragment.flatMap { Data(base64Encoded: $0) }
    parts?.fragment = nil
    guard let url = parts?.url, let bytes, bytes.count == 32 else { throw Failure.noDesk }
    self.url = url
    key = SymmetricKey(data: bytes)
  }

  /// Sealed, because a code is a secret for its minutes (R-466). Comes back when the Mac says how the pairing ended.
  func add(code: String) async throws {
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.timeoutInterval = 180
    request.httpBody = try AES.GCM.seal(Data(code.utf8), using: key).combined
    guard try await status(of: request) == 200 else { throw Failure.notAdded }
  }

  /// Brings up the system's question about the local network before the system's own screens are up.
  func isThere() async throws -> Bool { try await status(of: URLRequest(url: url)) == 204 }

  private func status(of request: URLRequest) async throws -> Int? {
    let (_, response) = try await URLSession(configuration: .ephemeral).data(for: request)
    return (response as? HTTPURLResponse)?.statusCode
  }
}
