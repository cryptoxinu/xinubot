import Foundation
import XinuPlatform
import XinuSecurity
import XinuSpeech

extension Platform {
  /// The Mac's side of the seams.
  @MainActor static func mac(
    keys: any KeyVault, mirror: any MirrorVault, meetings: (any OwnerMeetings)? = nil,
    files: MacFiles
  ) -> Platform {
    Platform(
      keys: keys, mirror: mirror, notifier: MacNotifier(), links: MacLinks(), session: MacSession(),
      notes: MacOwnerNotes(), meetings: meetings, files: files)
  }
}

/// What this Mac keeps in its Keychain. It has one access group, the app's own, so no entry names it.
struct MacKeys {
  private static let service = "xinu-bot"

  let identities: any IdentityStore
  let vault: any KeyVault
  let mirror: any MirrorVault
  /// Where what was heard in a meeting waits, sealed.
  let meetings: @MainActor @Sendable () throws -> MeetingSpool

  static var standard: MacKeys {
    #if DEBUG
      // An unsigned build has no Keychain of its own, and only a development daemon accepts its software keys.
      MacKeys(
        identities: MemoryIdentityStore(), vault: SoftwareVault(),
        mirror: MemoryVault(persistent: true),
        meetings: { MeetingSpool(folder: nil, seal: OpenSeal()) })
    #else
      let store = MacVault(keys: KeychainStoreKey(service: service))
      return MacKeys(
        identities: KeychainIdentityStore(service: service),
        vault: EnclaveVault(service: service, prompt: SystemPrompt.afterName),
        mirror: store, meetings: { try store.meetings() })
    #endif
  }
}
