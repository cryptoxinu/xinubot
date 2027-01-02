/// What only a signed build on real devices can show: the owner's part of spike E15, which has not run. The rehearsal
/// (docs/operations/vault-rehearsal.md) corrects this file, and nothing else has to change.
public enum DeviceFacts {
  /// E15 Q2: one Face ID covers a signature of the approval key and an opening with the vault key. Where this is false
  /// the app asks for each by name, so that no prompt comes up unannounced.
  public static let oneFaceSignsAndOpens = true

  public enum Picture: Sendable, CaseIterable { case screenshot, recording, sharing, switcher }

  /// E15 Q6: the pictures of this system that show a value in spite of `keptOutOfPictures`. A screen that shows one says so.
  /// macOS no longer heeds the setting that left a window out, so all three count as shown there until it is measured.
  public static let picturesThatShow: Set<Picture> =
    Compat.isPhone ? [] : [.screenshot, .recording, .sharing]

  /// E15 Q7: what the pasteboard holds goes by itself and stays on this device. macOS has no end of its own, so the app
  /// clears what it put there itself.
  public static let pasteboardEndsByItself = Compat.isPhone
}
