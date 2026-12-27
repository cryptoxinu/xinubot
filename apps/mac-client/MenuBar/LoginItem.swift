import ServiceManagement
import XinuFeatures

extension LoginWay {
  /// The app itself, as the system lists it under Login Items.
  static var system: LoginWay {
    LoginWay {
      switch SMAppService.mainApp.status {
      case .enabled: .on
      case .requiresApproval: .waitsForSystem
      default: .off
      }
    } turn: { on in
      if on { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() }
    } showSettings: {
      SMAppService.openSystemSettingsLoginItems()
    }
  }

  /// A test and a demo change nothing on the Mac they run on.
  static var none: LoginWay { LoginWay(state: { .off }, turn: { _ in }, showSettings: {}) }
}
