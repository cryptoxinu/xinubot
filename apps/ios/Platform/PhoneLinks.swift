import AuthenticationServices
import MessageUI
import UIKit
import XinuPlatform

/// Leaves the app, for a page in the browser or a text in Messages.
struct PhoneLinks: LinkOpener {
  @MainActor func browse(_ url: URL) async -> Bool {
    guard url.scheme == "https" || url.scheme == "http" else { return false }
    return await UIApplication.shared.open(url)
  }

  func consent(_ url: URL, callbackScheme: String) async throws -> URL {
    try await PhoneConsent().run(url, callbackScheme)
  }

  @MainActor var fillsInMessages: Bool { MFMessageComposeViewController.canSendText() }

  @MainActor func compose(_ request: ComposeRequest) async -> ComposeResult {
    if MFMessageComposeViewController.canSendText() {
      guard let screen = Self.screen else { return .failed }
      return await PhoneCompose().run(request, over: screen)
    }
    guard let messages = request.chat ?? URL(string: "sms:"),
      await UIApplication.shared.open(messages)
    else { return .failed }
    UIPasteboard.general.string = request.text
    return .copied
  }

  /// What is in front, also a card that is open as a sheet.
  @MainActor private static var screen: UIViewController? {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    var screen = scenes.lazy.compactMap(\.keyWindow).first?.rootViewController
    while let next = screen?.presentedViewController, !next.isBeingDismissed { screen = next }
    return screen
  }
}

/// The system's own sheet for a text. It tells the app how it was closed. What the owner sent there counts only when
/// they say so or Messages has it.
@MainActor
private final class PhoneCompose: NSObject, MFMessageComposeViewControllerDelegate {
  private var answer: CheckedContinuation<ComposeResult, Never>?
  /// The sheet keeps no hold of whom it tells.
  private var me: PhoneCompose?

  func run(_ request: ComposeRequest, over screen: UIViewController) async -> ComposeResult {
    await withCheckedContinuation { continuation in
      (answer, me) = (continuation, self)
      let sheet = MFMessageComposeViewController()
      sheet.messageComposeDelegate = self
      sheet.recipients = request.participants
      sheet.body = request.text
      screen.present(sheet, animated: true)
    }
  }

  nonisolated func messageComposeViewController(
    _ controller: MFMessageComposeViewController, didFinishWith result: MessageComposeResult
  ) {
    MainActor.assumeIsolated {
      controller.dismiss(animated: true)
      let how: ComposeResult =
        switch result {
        case .cancelled: .closed
        case .failed: .failed
        default: .opened
        }
      answer?.resume(returning: how)
      (answer, me) = (nil, nil)
    }
  }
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
