import AppKit
import ApplicationServices
import Contacts
import CoreGraphics
import EventKit
import HelperCore
import ServiceManagement
import UserNotifications

/// The status calls of macOS. None of them shows a question.
extension PermissionProbe {
  static let notifications = PermissionProbe {
    switch await UNUserNotificationCenter.current().notificationSettings().authorizationStatus {
    case .authorized, .provisional: .granted
    case .notDetermined: .notAsked
    case .denied: .denied
    @unknown default: .unknown
    }
  }
  static func login(_ agentFile: String) -> PermissionProbe {
    PermissionProbe {
      switch SMAppService.agent(plistName: agentFile).status {
      case .enabled: .granted
      case .requiresApproval: .denied
      case .notRegistered, .notFound: .notAsked
      @unknown default: .unknown
      }
    }
  }
  /// macOS says yes or no, and not whether it was asked.
  static let accessibility = PermissionProbe { AXIsProcessTrusted() ? .granted : .missing }
  static let screen = PermissionProbe { CGPreflightScreenCaptureAccess() ? .granted : .missing }
  static func events(_ kind: EKEntityType) -> PermissionProbe {
    PermissionProbe {
      switch EKEventStore.authorizationStatus(for: kind) {
      case .fullAccess: .granted
      case .notDetermined: .notAsked
      case .denied, .restricted, .writeOnly: .denied
      @unknown default: .unknown
      }
    }
  }
  static let contacts = PermissionProbe {
    switch CNContactStore.authorizationStatus(for: .contacts) {
    case .authorized: .granted
    case .notDetermined: .notAsked
    case .denied, .restricted, .limited: .denied
    @unknown default: .unknown
    }
  }
  /// What the switches of L08 read too.
  static func namespace(_ name: String, _ permissions: any Permissions) -> PermissionProbe {
    PermissionProbe {
      switch permissions.status(name) {
      case .ok, .notNeeded: .granted
      case .notAsked: .notAsked
      case .missing: .missing
      }
    }
  }
}

extension PermissionRequest {
  init(_ pane: SettingsPane, ask: @escaping @Sendable () async -> Void) {
    self.init(ask: ask, openSettings: { await pane.open() })
  }
  /// macOS has no question, so its button always opens the place.
  init(byHand pane: SettingsPane) {
    self.init(ask: { await pane.open() }, openSettings: { await pane.open() })
  }
  /// macOS has no part in it: the switch asks for a finger or the password.
  static let ours = PermissionRequest(ask: {}, openSettings: {})
}

/// The places of System Settings.
enum SettingsPane: Sendable {
  case notifications, login
  case privacy(String)

  @MainActor func open() {
    let page: String
    switch self {
    case .login: return SMAppService.openSystemSettingsLoginItems()
    case .notifications: page = "com.apple.Notifications-Settings.extension"
    case .privacy(let place): page = "com.apple.settings.PrivacySecurity.extension?\(place)"
    }
    if let url = URL(string: "x-apple.systempreferences:\(page)") { NSWorkspace.shared.open(url) }
  }
}

extension PermissionRegistry {
  /// Every row of this version. A row shows once its namespace is installed. The folders come with the lane that
  /// installs `files`, as the owner picks them in its panel.
  public static func standard(
    agentFile: String, permissions: any Permissions
  ) -> PermissionRegistry {
    var all = PermissionRegistry()
    all.register(
      .notifications, .notifications,
      .init(.notifications) {
        _ = try? await UNUserNotificationCenter.current().requestAuthorization(
          options: [.alert, .sound])
      })
    all.register(
      .login, .login(agentFile),
      .init(.login) { try? SMAppService.agent(plistName: agentFile).register() })
    all.register(
      .accessibility, .accessibility,
      .init(.privacy("Privacy_Accessibility")) {
        _ = AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary)
      })
    all.register(
      .screen, .screen,
      .init(.privacy("Privacy_ScreenCapture")) { _ = CGRequestScreenCaptureAccess() })
    all.register(
      .calendars, .events(.event),
      .init(.privacy("Privacy_Calendars")) {
        _ = try? await EKEventStore().requestFullAccessToEvents()
      })
    all.register(
      .reminders, .events(.reminder),
      .init(.privacy("Privacy_Reminders")) {
        _ = try? await EKEventStore().requestFullAccessToReminders()
      })
    all.register(
      .contacts, .contacts,
      .init(.privacy("Privacy_Contacts")) {
        _ = try? await CNContactStore().requestAccess(for: .contacts)
      })
    all.register(
      .notes, .namespace("apple.notes", permissions),
      .init(.privacy("Privacy_Automation")) { _ = await permissions.ask("apple.notes") })
    for row in [PermissionRow.backup, .passwords, .otherMacs, .textGrants] {
      all.register(row, .namespace(row.namespace ?? "", permissions), .ours)
    }
    all.register(
      .fullDisk, .namespace("apple.messages", permissions),
      .init(byHand: .privacy("Privacy_AllFiles")))
    return all
  }
}
