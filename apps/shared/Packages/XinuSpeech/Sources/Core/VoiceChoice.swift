import Foundation
import XinuProtocol

/// A voice that the system has on this device.
public struct SystemVoice: Sendable, Equatable, Identifiable {
  public enum Quality: Int, Sendable, Comparable {
    case plain, enhanced, premium
    public static func < (left: Quality, right: Quality) -> Bool { left.rawValue < right.rawValue }
  }

  public let id: String
  public let name: String
  /// As in "en-GB".
  public let language: String
  public let quality: Quality
  /// Made for fun, or old. It is taken only when there is no other.
  public let isOdd: Bool
  /// It sounds like somebody who lives. No bot has such a voice, also when there is no other.
  public let isSomebody: Bool

  public init(
    id: String, name: String, language: String, quality: Quality, isOdd: Bool = false,
    isSomebody: Bool = false
  ) {
    self.id = id
    self.name = name
    self.language = language
    self.quality = quality
    self.isOdd = isOdd
    self.isSomebody = isSomebody
  }
}

public protocol SystemVoices: Sendable {
  func all() -> [SystemVoice]
}

/// Each bot keeps one voice without anybody choosing it, and the owner can pick another.
public enum VoiceChoice {
  public static func voice(
    for bot: Slug, in locale: Locale, picked: String?, among all: [SystemVoice]
  ) -> SystemVoice? {
    let fitting = offered(in: locale, among: all)
    if let voice = fitting.first(where: { $0.id == picked }) { return voice }
    guard let best = fitting.first?.quality else { return nil }
    let good = fitting.filter { $0.quality == best }.sorted { $0.id < $1.id }
    return good[Int(number(of: bot) % UInt64(good.count))]
  }

  /// Those of the language, the best first. Those of the same region come before all others when there are any.
  public static func offered(in locale: Locale, among all: [SystemVoice]) -> [SystemVoice] {
    guard let language = locale.language.languageCode?.identifier else { return [] }
    let same = all.filter {
      !$0.isSomebody
        && Locale(identifier: $0.language).language.languageCode?.identifier == language
    }
    let region = locale.region?.identifier
    let near = same.filter { Locale(identifier: $0.language).region?.identifier == region }
    let usual = [near, same].lazy.map { $0.filter { !$0.isOdd } }.first { !$0.isEmpty }
    return (usual ?? same).sorted { ($1.quality, $0.name, $0.id) < ($0.quality, $1.name, $1.id) }
  }

  /// The same on every start, which `hashValue` is not.
  static func number(of words: String) -> UInt64 {
    words.utf8.reduce(0xcbf2_9ce4_8422_2325) { ($0 ^ UInt64($1)) &* 0x100_0000_01b3 }
  }
}
