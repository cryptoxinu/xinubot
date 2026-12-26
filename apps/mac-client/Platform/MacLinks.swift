import AppKit
import AuthenticationServices
import XinuPlatform

/// Leaves the app, for a page in the browser.
struct MacLinks: LinkOpener {
  @MainActor func browse(_ url: URL) async -> Bool {
    guard url.scheme == "https" || url.scheme == "http" else { return false }
    return (try? await NSWorkspace.shared.open(url, configuration: .init())) != nil
  }

  func consent(_ url: URL, callbackScheme: String) async throws -> URL {
    try await MacConsent().run(url, callbackScheme)
  }

  /// Lane L23 opens the Messages app here.
  func compose(_ request: ComposeRequest) async -> ComposeResult { .failed }
}

/// The system's own sign-in window. The app sees only the address it comes back with.
@MainActor
private final class MacConsent: NSObject, ASWebAuthenticationPresentationContextProviding {
  private var session: ASWebAuthenticationSession?

  func run(_ url: URL, _ scheme: String) async throws -> URL {
    defer { session = nil }
    return try await withCheckedThrowingContinuation { continuation in
      let session = ASWebAuthenticationSession(url: url, callback: .customScheme(scheme)) {
        found, error in
        if let found {
          continuation.resume(returning: found)
        } else {
          continuation.resume(throwing: error ?? CancellationError())
        }
      }
      session.presentationContextProvider = self
      session.prefersEphemeralWebBrowserSession = true
      self.session = session
      session.start()
    }
  }

  func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
    NSApplication.shared.mainWindow ?? ASPresentationAnchor()
  }
}
