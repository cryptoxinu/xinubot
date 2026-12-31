/// What a restore does with a thing that this Mac alone keeps. Whoever adds a name to the Keychain says it here, and a
/// name that is missing turns each test red that writes it.
enum AtRestore {
  /// It belongs to the host that was here. It goes aside, and the restored one makes or gets its own.
  case ends
  /// It goes aside too, and lies there as it is until something of the restore is written over it.
  case mayChange
  /// A restore has nothing to do with it.
  case stays

  init?(_ name: String) {
    switch SecretName(name) {
    case .identity, .connector, .mcp, .hook: self = .ends
    // The restored host makes its own (R-352), as the one before may be in other hands. Every device pairs again anyway.
    case .link: self = .ends
    case .backup: self = .mayChange
    // Its key is in force from then on, and when the restore is given up it comes back to be used once more.
    case .incoming: self = .ends
    case .push, .provider, .site: self = .stays
    // A system that does not find its key asks for it.
    case .system: self = .stays
    // On the same Mac it still fits the digests of the backup. On another one the daemon makes them anew.
    case .errands: self = .stays
    // They open `house/`, which stays on this Mac beside them (`Aside.stays`). A backup holds neither: on another Mac each
    // device has to be added again.
    case .house: self = .stays
    case nil:
      switch name {
      case Secrets.vaultPoint: self = .mayChange
      // What is sealed for the devices of before is lost to those that come back.
      case VaultSealer.ownerName: self = .ends
      // On the same Mac they open what lies in the backup. The restore takes over the name that the backup carries.
      case VaultSealer.installationName, EnclaveHostKey.name: self = .mayChange
      // An older count would allow more guesses.
      case VaultGuesses.storeName: self = .stays
      // The Enclave of this Mac made it and it opens nowhere else, so no earlier host can have it, unlike the key of the
      // link. The phones know this Mac by it, and nothing of a backup writes over it.
      case EnclaveHostSigner.name: self = .stays
      // The disk of the bot's Mac stays where it is (`Aside.stays`), and nothing else opens it.
      case _ where name.hasPrefix(Secrets.guest): self = .stays
      // The same Mac stands in the same home.
      case Secrets.network: self = .stays
      // From a device that the owner was still asked about (R-541). No device outlives a restore.
      case _ where name.hasPrefix(Secrets.waiting): self = .ends
      default: return nil
      }
    }
  }
  /// A second copy of it lies aside until the owner has read what the restore changed.
  var goesAside: Bool { self != .stays }
}
