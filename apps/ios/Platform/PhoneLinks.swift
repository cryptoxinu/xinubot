import AuthenticationServices
import UIKit
import XinuPlatform

/// Leaves the app, for a page in the browser.
struct PhoneLinks: LinkOpener {
  @MainActor func browse(_ url: URL) async -> Bool {
    guard url.scheme == "https" || url.scheme == "http" else { return false }
    return await UIApplication.shared.open(url)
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
  private var time = UIBackgroundTaskIdentifier.invalid

  func run(_ url: URL, _ scheme: String) async throws -> URL {
    // Whoever leaves for a code in another app comes back to a sign-in that still waits.
    time = UIApplication.shared.beginBackgroundTask(withName: "Sign-in") { [weak self] in
      self?.endTime()
    }
    defer {
      session = nil
      endTime()
    }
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
      // Whoever is signed in to the service in Safari only has to say yes, and types no password.
      session.prefersEphemeralWebBrowserSession = false
      self.session = session
      session.start()
    }
  }

  private func endTime() {
    guard time != .invalid else { return }
    UIApplication.shared.endBackgroundTask(time)
    time = .invalid
  }

  func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    return scenes.lazy.compactMap(\.keyWindow).first ?? ASPresentationAnchor(windowScene: scenes[0])
  }
}
