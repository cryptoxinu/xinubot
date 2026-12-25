import SwiftUI
import XinuFeatures
import XinuLink
import XinuPlatform
import XinuSecurity
import XinuSync

@main
struct XinuPhoneApp: App {
  static let title = "Xinu Bot"
  /// The Keychain entries and the store of this app.
  static let service = "xinu-bot"

  @State private var client = Client(
    platform: .phone, identities: Self.identities, transport: AppWays.standard)

  var body: some Scene {
    WindowGroup {
      #if DEBUG
        if let start = DemoStart.asked {
          DemoRoot(start: start)
        } else {
          root
        }
      #else
        root
      #endif
    }
  }

  private var root: some View {
    AppView(client: client, scanner: CodeScanner { CodeCamera(found: $0) })
  }

  private static var identities: any IdentityStore {
    #if DEBUG && targetEnvironment(simulator)
      // An unsigned build has no Keychain of its own, and only a development daemon accepts its software keys.
      MemoryIdentityStore()
    #else
      KeychainIdentityStore(service: service)
    #endif
  }
}

extension Platform {
  @MainActor static var phone: Platform {
    #if DEBUG && targetEnvironment(simulator)
      let keys: any KeyVault = SoftwareVault()
    #else
      let keys: any KeyVault = EnclaveVault(service: XinuPhoneApp.service)
    #endif
    return Platform(
      keys: keys, mirror: PhoneVault(folder: PhoneVault.standard), notifier: PhoneNotifier(),
      links: PhoneLinks(), session: PhoneSession())
  }
}
