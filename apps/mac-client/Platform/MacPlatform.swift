import Foundation
import XinuPlatform
import XinuSecurity

extension Platform {
  /// The Mac's side of the seams.
  @MainActor static func mac(keys: any KeyVault, mirror: any MirrorVault, files: MacFiles)
    -> Platform
  {
    Platform(
      keys: keys, mirror: mirror, notifier: MacNotifier(), links: MacLinks(), session: MacSession(),
      notes: MacOwnerNotes(), files: files)
  }
}

/// What this Mac keeps in its Keychain. It has one access group, the app's own, so no entry names it.
struct MacKeys {
  private static let service = "xinu-bot"

  let identities: any IdentityStore
  let vault: any KeyVault
  let mirror: any MirrorVault

  static var standard: MacKeys {
    #if DEBUG
      // An unsigned build has no Keychain of its own, and only a development daemon accepts its software keys.
      MacKeys(
        identities: MemoryIdentityStore(), vault: SoftwareVault(),
        mirror: MemoryVault(persistent: true))
    #else
      MacKeys(
        identities: KeychainIdentityStore(service: service),
        vault: EnclaveVault(service: service, prompt: SystemPrompt.afterName),
        mirror: MacVault(keys: KeychainStoreKey(service: service)))
    #endif
  }
}
