import AppIntents
import XinuShared

/// "Take over" under a call on the lock screen. The system asks for the unlock and brings the app to the front first, so
/// nobody speaks in a call from a locked phone. A link could not do this: any page can open a link.
struct TakeCallOver: AppIntent {
  static let title: LocalizedStringResource = "Take Over a Call"
  static let isDiscoverable = false
  static let supportedModes: IntentModes = .foreground
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

  @Parameter(title: "Call") var call: String

  init() {}
  init(call: String) { self.call = call }

  @MainActor func perform() async throws -> some IntentResult {
    TakenCall.shared.take(call)
    return .result()
  }
}
