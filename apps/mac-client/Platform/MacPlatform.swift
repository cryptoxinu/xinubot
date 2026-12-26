import Foundation
import XinuPlatform
import XinuSecurity

extension Platform {
  /// The Mac's side of the seams.
  @MainActor static func mac(keys: any KeyVault, mirror: any MirrorVault) -> Platform {
    Platform(
      keys: keys, mirror: mirror, notifier: MacNotifier(), links: MacLinks(), session: MacSession())
  }
}

/// What this Mac keeps in its Keychain. It has one access group, the app's own, so no entry names it.
struct MacKeys {
  private static let service = "xinu-bot"

  let identities: any IdentityStore
  let vault: any KeyVault

  static var standard: MacKeys {
    #if DEBUG
      // An unsigned build has no Keychain of its own, and only a development daemon accepts its software keys.
      MacKeys(identities: MemoryIdentityStore(), vault: SoftwareVault())
    #else
      MacKeys(
        identities: KeychainIdentityStore(service: service), vault: EnclaveVault(service: service))
    #endif
  }
}
