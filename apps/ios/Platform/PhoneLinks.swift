import AuthenticationServices
import UIKit
import XinuPlatform

/// Leaves the app: a page in the browser, the app of the private network.
struct PhoneLinks: LinkOpener {
  /// The daemon is published with Tailscale Serve (decision D38).
  private static let networkApp = URL(string: "tailscale://")!
  private static let networkAppInStore = URL(string: "https://apps.apple.com/app/id1470499037")!

  @MainActor func browse(_ url: URL) async -> Bool {
    guard url.scheme == "https" || url.scheme == "http" else { return false }
    return await UIApplication.shared.open(url)
  }

  @MainActor func openNetworkApp() async {
    if await UIApplication.shared.open(Self.networkApp) { return }
    _ = await UIApplication.shared.open(Self.networkAppInStore)
  }

  func consent(_ url: URL, callbackScheme: String) async throws -> URL {
    try await PhoneConsent().run(url, callbackScheme)
  }

  /// Lane L23 opens the Messages app here.
  func compose(_ request: ComposeRequest) async -> ComposeResult { .failed }
}

/// The system's own sign-in window. The app sees only the address it comes back with.
@MainActor
private final class PhoneConsent: NSObject, ASWebAuthenticationPresentationContextProviding {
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
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    return scenes.lazy.compactMap(\.keyWindow).first ?? ASPresentationAnchor(windowScene: scenes[0])
  }
}
