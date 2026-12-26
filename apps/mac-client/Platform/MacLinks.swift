import AppKit
import AuthenticationServices
import XinuPlatform

/// Leaves the app, for a page in the browser or a text in Messages.
struct MacLinks: LinkOpener {
  @MainActor func browse(_ url: URL) async -> Bool {
    guard url.scheme == "https" || url.scheme == "http" else { return false }
    return (try? await NSWorkspace.shared.open(url, configuration: .init())) != nil
  }

  func consent(_ url: URL, callbackScheme: String) async throws -> URL {
    try await MacConsent().run(url, callbackScheme)
  }

  @MainActor var fillsInMessages: Bool { Self.canFillIn }
  /// It asks the system, and every card asks for it.
  @MainActor private static let canFillIn = messages(for: "") != nil

  @MainActor private static func messages(for text: String) -> NSSharingService? {
    let service = NSSharingService(named: .composeMessage)
    return service?.canPerform(withItems: [text]) == true ? service : nil
  }

  @MainActor func compose(_ request: ComposeRequest) async -> ComposeResult {
    if let service = Self.messages(for: request.text) {
      return await MacCompose(service).run(request)
    }
    guard await Self.openMessages(request.chat) else { return .failed }
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(request.text, forType: .string)
    return .copied
  }

  @MainActor private static func openMessages(_ chat: URL?) async -> Bool {
    let desk = NSWorkspace.shared
    if let chat, (try? await desk.open(chat, configuration: .init())) != nil { return true }
    guard let app = desk.urlForApplication(withBundleIdentifier: "com.apple.MobileSMS") else {
      return false
    }
    return (try? await desk.openApplication(at: app, configuration: .init())) != nil
  }
}

/// The system's own window for a text. It tells the app how it was closed, and never that something went.
@MainActor
private final class MacCompose: NSObject, NSSharingServiceDelegate {
  private let service: NSSharingService
  private var answer: CheckedContinuation<ComposeResult, Never>?
  /// The service keeps no hold of whom it tells.
  private var me: MacCompose?

  init(_ service: NSSharingService) { self.service = service }

  func run(_ request: ComposeRequest) async -> ComposeResult {
    await withCheckedContinuation { continuation in
      (answer, me) = (continuation, self)
      service.delegate = self
      service.recipients = request.participants
      service.perform(withItems: [request.text])
    }
  }

  private func end(_ result: ComposeResult) {
    answer?.resume(returning: result)
    (answer, me) = (nil, nil)
  }

  func sharingService(_ service: NSSharingService, didShareItems items: [Any]) { end(.opened) }

  func sharingService(
    _ service: NSSharingService, didFailToShareItems items: [Any], error: any Error
  ) {
    end((error as? CocoaError)?.code == .userCancelled ? .closed : .failed)
  }

  func sharingService(
    _ service: NSSharingService, sourceWindowForShareItems items: [Any],
    sharingContentScope: UnsafeMutablePointer<NSSharingService.SharingContentScope>
  ) -> NSWindow? {
    NSApplication.shared.mainWindow
  }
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
