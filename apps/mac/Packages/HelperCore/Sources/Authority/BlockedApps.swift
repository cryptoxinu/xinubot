/// The agent never drives Xinu Host or the chat app (SEC-160). The desktop operations ask before every event.
public struct BlockedApps: Sendable {
  private let ids: Set<String>

  public init(host: String, client: String) {
    // macOS compares bundle ids without regard to case.
    ids = [host.lowercased(), client.lowercased()]
  }

  public func contains(_ bundleId: String?) -> Bool {
    bundleId.map { ids.contains($0.lowercased()) } ?? false
  }

  /// True when any of the three is one of them, whatever app the caller named.
  public func refuses(target: String?, pointerOwner: String?, keyWindow: String?) -> Bool {
    contains(target) || contains(pointerOwner) || contains(keyWindow)
  }
}
