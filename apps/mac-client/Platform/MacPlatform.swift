import XinuPlatform

extension Platform {
  /// The Mac's side of the seams. Lane L35a brings the two that are still open: the keys behind Touch ID, and the
  /// folder and the key that seal the store. Until then no release build can be paired.
  @MainActor static func mac(keys: any KeyVault, mirror: any MirrorVault) -> Platform {
    Platform(
      keys: keys, mirror: mirror, notifier: MacNotifier(), links: MacLinks(), session: MacSession())
  }
}
