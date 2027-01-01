import Foundation
import Observation
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSpeech

/// What a Mac has for hearing a name. A phone has none of it: there Siri alone may listen all the time.
public struct WakeGear: Sendable {
  public let source: any MeetingSource
  public let writer: any NameWriter
  public let reader: any CallReader
  public let microphone: any Microphone
  /// Where the owner allows the microphone after a no.
  public let openSettings: @MainActor @Sendable () -> Void
  /// The app is not put to rest by the system while it listens. The Mac may still fall asleep.
  public let staysAwake: @MainActor @Sendable (Bool) -> Void

  public init(
    source: any MeetingSource, writer: any NameWriter, reader: any CallReader,
    microphone: any Microphone,
    openSettings: @escaping @MainActor @Sendable () -> Void,
    staysAwake: @escaping @MainActor @Sendable (Bool) -> Void = { _ in }
  ) {
    self.source = source
    self.writer = writer
    self.reader = reader
    self.microphone = microphone
    self.openSettings = openSettings
    self.staysAwake = staysAwake
  }
}

/// For which names this Mac listens. None, until the owner says so.
@MainActor @Observable
public final class WakeOptions {
  struct Values: Codable, Sendable, Equatable {
    var isAll = false
    /// Marks of bots and not their names, for this lies open on the Mac.
    var bots: Set<String> = []
  }

  private(set) var values: Values {
    didSet { defaults?.set(try? JSONEncoder().encode(values), forKey: Self.key) }
  }
  @ObservationIgnored private let defaults: UserDefaults?
  private static let key = "wake"

  public init(defaults: UserDefaults?) {
    self.defaults = defaults
    values =
      defaults?.data(forKey: Self.key).flatMap { try? JSONDecoder().decode(Values.self, from: $0) }
      ?? Values()
  }

  public var isOn: Bool { values.isAll || !values.bots.isEmpty }
  func has(_ bot: Slug) -> Bool { values.isAll || values.bots.contains(TalkValues.mark(bot)) }

  func set(all isOn: Bool) { values = Values(isAll: isOn) }

  /// `all`: the bots that there are, for one that is taken out of all of them.
  func set(_ bot: Slug, _ isOn: Bool, of all: [Slug]) {
    guard has(bot) != isOn else { return }
    var bots = values.isAll ? Set(all.map(TalkValues.mark)) : values.bots
    if isOn { bots.insert(TalkValues.mark(bot)) } else { bots.remove(TalkValues.mark(bot)) }
    values = Values(bots: bots)
  }
}

extension EnvironmentValues {
  /// Whoever listens for a name on this device. Nil on a phone.
  @Entry public var wakeDesk: WakeDesk?
}
