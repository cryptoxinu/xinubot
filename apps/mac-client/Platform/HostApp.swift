import AppKit

/// Xinu Host, when it is on this Mac too.
@MainActor
enum HostApp {
  /// Wherever it lies. An app that does not know its own name cannot look, and then it says yes: a Mac that may be the
  /// host gets no approval key.
  static func isHere(
    beside client: String? = Bundle.main.bundleIdentifier,
    find: (String) -> URL? = { NSWorkspace.shared.urlForApplication(withBundleIdentifier: $0) }
  ) -> Bool {
    guard let client, client.hasSuffix(".client") else { return true }
    return find(client.dropLast("client".count) + "host") != nil
  }
}
