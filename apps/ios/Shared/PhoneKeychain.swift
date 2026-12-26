import Foundation

/// The names under which the app and its notification extension find the same entries.
enum PhoneKeychain {
  static let service = "xinu-bot"
  /// With the prefix of whoever signs the build, which stands in no file here.
  static let shared = Bundle.main.object(forInfoDictionaryKey: "XinuSharedGroup") as? String
}
