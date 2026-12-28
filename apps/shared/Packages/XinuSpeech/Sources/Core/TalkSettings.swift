import Foundation
import Observation
import XinuProtocol

/// How this device listens and speaks. It stays on the device, and another one has its own.
public struct TalkValues: Codable, Sendable, Equatable {
  public enum SpeakReplies: String, Codable, Sendable, CaseIterable { case off, headphones, always }

  public var sendOnRelease = false
  public var speakReplies = SpeakReplies.headphones
  /// Nil is the language of the device.
  public var language: String?
  public var rate = 1.0
  /// The voices that the owner picked, by the mark of the bot. The others get one by themselves.
  private var voices: [String: String] = [:]
  /// Whether they wear it, by the mark of what plays over Bluetooth. What is not here was not asked about.
  private var worn: [String: Bool] = [:]
  /// Whether answers should be read was asked, and is not asked again.
  public var hasAsked = false
  /// Languages that were offered once.
  public var offered: Set<String> = []

  public static let slowest = 0.5
  public static let fastest = 2.0
  public static let step = 0.25

  public init() {}

  /// These settings lie open on the device, so no name that the owner gave to a bot or to their headphones is in them.
  private static func mark(_ name: String) -> String {
    String(VoiceChoice.number(of: name), radix: 16)
  }

  public func voice(of bot: Slug) -> String? { voices[Self.mark(bot)] }
  public mutating func pick(_ voice: String, for bot: Slug) { voices[Self.mark(bot)] = voice }

  /// Nil when the owner has not said it of this very device.
  public func wears(_ device: SoundDevice) -> Bool? { worn[Self.mark(device.id)] }
  public mutating func say(isWorn: Bool, _ device: SoundDevice) {
    worn[Self.mark(device.id)] = isWorn
  }

  /// What an older or a newer app wrote. A value that this one cannot read is the usual one.
  public init(from decoder: any Decoder) throws {
    let values = try decoder.container(keyedBy: CodingKeys.self)
    func read<Value: Decodable>(_ key: CodingKeys, _ usual: Value) -> Value {
      (try? values.decodeIfPresent(Value.self, forKey: key)) ?? usual
    }
    sendOnRelease = read(.sendOnRelease, false)
    speakReplies = read(.speakReplies, .headphones)
    language = read(.language, nil)
    rate = min(max(read(.rate, 1), Self.slowest), Self.fastest)
    voices = read(.voices, [:])
    worn = read(.worn, [:])
    hasAsked = read(.hasAsked, false)
    offered = read(.offered, [])
  }

  public mutating func set(_ said: SaidSetting) {
    switch said {
    case .speakReplies(let when): (speakReplies, hasAsked) = (when, true)
    case .sendOnRelease(let isOn): sendOnRelease = isOn
    case .slower: rate = max(rate - Self.step, Self.slowest)
    case .faster: rate = min(rate + Self.step, Self.fastest)
    }
  }
}

/// Another pairing begins with the usual values, for the bots and their voices are others then.
@MainActor @Observable
public final class TalkSettings {
  public var values: TalkValues {
    didSet {
      guard values != oldValue else { return }
      save()
      changed()
    }
  }
  /// Whoever reads aloud heeds a new setting at once.
  @ObservationIgnored var changed: () -> Void = {}
  @ObservationIgnored private let device: DeviceId
  @ObservationIgnored private let defaults: UserDefaults
  private nonisolated static let key = "talking"

  private struct Kept: Codable {
    let device: DeviceId
    let values: TalkValues
  }

  public init(device: DeviceId, defaults: UserDefaults = .standard) {
    self.device = device
    self.defaults = defaults
    let kept = defaults.data(forKey: Self.key).flatMap {
      try? JSONDecoder().decode(Kept.self, from: $0)
    }
    values = kept.flatMap { $0.device == device ? $0.values : nil } ?? TalkValues()
    // Those of a pairing that ended while the app was closed.
    if let kept, kept.device != device { Self.forget(in: defaults) }
  }

  /// When the pairing is over, nothing of it stays.
  public static func forget(in defaults: UserDefaults = .standard) {
    defaults.removeObject(forKey: key)
  }

  /// In which language the owner speaks here, for work that has no pairing at hand.
  public static func language(in defaults: UserDefaults = .standard) -> Locale {
    let kept = defaults.data(forKey: key).flatMap { try? JSONDecoder().decode(Kept.self, from: $0) }
    return kept?.values.language.map(Locale.init(identifier:)) ?? .current
  }

  public var locale: Locale { values.language.map(Locale.init(identifier:)) ?? .current }

  private func save() {
    guard let data = try? JSONEncoder().encode(Kept(device: device, values: values)) else { return }
    defaults.set(data, forKey: Self.key)
  }
}

/// A whole message that says how this device should listen or speak. `shared/grammar/talk.en.json` has the same words,
/// and a test compares the two.
public enum SaidSetting: Sendable, Equatable {
  case speakReplies(TalkValues.SpeakReplies)
  case sendOnRelease(Bool)
  case slower
  case faster

  public init?(_ words: String) {
    guard let found = Self.phrases[Said.plain(words)] else { return nil }
    self = found
  }

  public static let phrases: [String: SaidSetting] = [
    "read your answers aloud": .speakReplies(.always),
    "read answers aloud": .speakReplies(.always),
    "stop reading aloud": .speakReplies(.off),
    "stop reading your answers aloud": .speakReplies(.off),
    "only with headphones": .speakReplies(.headphones),
    "read aloud only with headphones": .speakReplies(.headphones),
    "send when i let go": .sendOnRelease(true),
    "ask me before sending": .sendOnRelease(false),
    "speak slower": .slower,
    "speak faster": .faster,
  ]
}
