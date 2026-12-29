import Foundation
import Observation
import SwiftUI
import XinuSpeech

/// What a Mac has for taking the notes of a meeting. A phone has none of it and shows the meetings all the same.
public struct MeetingGear: Sendable {
  public let source: any MeetingSource
  public let writer: any MeetingWriter
  public let microphone: any Microphone
  /// Where what was heard waits. Read when the first meeting begins, or when an earlier one is looked for.
  public let spool: @MainActor @Sendable () throws -> MeetingSpool
  /// Where the owner allows the microphone after a no.
  public let openSettings: @MainActor @Sendable () -> Void
  /// The Mac does not fall asleep by itself in the middle of a meeting.
  public let keepsAwake: @MainActor @Sendable (Bool) -> Void

  public init(
    source: any MeetingSource, writer: any MeetingWriter, microphone: any Microphone,
    spool: @escaping @MainActor @Sendable () throws -> MeetingSpool,
    openSettings: @escaping @MainActor @Sendable () -> Void,
    keepsAwake: @escaping @MainActor @Sendable (Bool) -> Void = { _ in }
  ) {
    self.source = source
    self.writer = writer
    self.microphone = microphone
    self.spool = spool
    self.openSettings = openSettings
    self.keepsAwake = keepsAwake
  }
}

/// How this Mac listens to a meeting.
@MainActor @Observable
public final class MeetingOptions {
  /// Also what the Mac plays, such as the others in a call.
  public var hearsMac: Bool { didSet { defaults?.set(hearsMac, forKey: Self.mac) } }
  public var keepsSound: Bool { didSet { defaults?.set(keepsSound, forKey: Self.sound) } }
  /// Meetings that the owner has deleted and of which something may still be on this Mac. Only their names stand here.
  @ObservationIgnored var toForget: Set<String> {
    didSet { defaults?.set(toForget.sorted(), forKey: Self.gone) }
  }
  @ObservationIgnored private let defaults: UserDefaults?
  private static let mac = "meeting.hearsMac"
  private static let sound = "meeting.keepsSound"
  private static let gone = "meeting.toForget"

  public init(defaults: UserDefaults?) {
    self.defaults = defaults
    hearsMac = defaults?.bool(forKey: Self.mac) ?? false
    keepsSound = defaults?.bool(forKey: Self.sound) ?? false
    toForget = Set(defaults?.stringArray(forKey: Self.gone) ?? [])
  }
}

extension EnvironmentValues {
  /// The notes of a meeting on this device. Nil on a phone.
  @Entry public var meetingDesk: MeetingDesk?
}
