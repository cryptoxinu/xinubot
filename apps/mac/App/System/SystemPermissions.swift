import AppKit
import Contacts
import EventKit
import HelperCore

/// The permissions of macOS, asked for only after a click.
struct SystemPermissions: Permissions {
  func status(_ namespace: String) -> Permission {
    switch namespace {
    case "apple.calendar": return Self.calendar(EKEventStore.authorizationStatus(for: .event))
    case "apple.contacts":
      switch CNContactStore.authorizationStatus(for: .contacts) {
      case .authorized: return .ok
      case .notDetermined: return .notAsked
      default: return .missing
      }
    case "apple.messages": return Self.readsMessages() ? .ok : .missing
    case "desktop": return AXIsProcessTrusted() && CGPreflightScreenCaptureAccess() ? .ok : .missing
    default: return .notNeeded
    }
  }

  func ask(_ namespace: String) async -> Bool {
    switch namespace {
    case "apple.calendar":
      return (try? await EKEventStore().requestFullAccessToEvents()) ?? false
    case "apple.contacts":
      return (try? await CNContactStore().requestAccess(for: .contacts)) ?? false
    case "apple.messages":
      // macOS has no prompt for this one. The owner adds the app to the list and clicks again.
      await Self.showSettings("Privacy_AllFiles")
      return Self.readsMessages()
    case "desktop":
      let isTrusted = AXIsProcessTrustedWithOptions(
        ["AXTrustedCheckOptionPrompt": true] as CFDictionary)
      return CGRequestScreenCaptureAccess() && isTrusted
    default: return false
    }
  }

  private static func calendar(_ status: EKAuthorizationStatus) -> Permission {
    switch status {
    case .fullAccess: .ok
    case .notDetermined: .notAsked
    default: .missing
    }
  }

  /// Without the right macOS refuses the file and shows nothing.
  private static func readsMessages() -> Bool {
    let path = URL.libraryDirectory.appending(path: "Messages/chat.db").path(percentEncoded: false)
    let file = open(path, O_RDONLY | O_CLOEXEC)
    if file >= 0 { close(file) }
    return file >= 0
  }

  @MainActor private static func showSettings(_ pane: String) {
    let address = "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?\(pane)"
    if let url = URL(string: address) { NSWorkspace.shared.open(url) }
  }
}
