import Foundation

public enum SessionEvent: Sendable, Equatable {
  case locked, unlocked, inactive, active, sleep, wake
  /// The owner touched the app or typed in it. How often it is told does not matter.
  case input
  /// Another app is in front, and the window can still be seen. Only a Mac says this.
  case behind
  /// Nothing of the windows can be seen any more, or something can again. Only a Mac says these.
  case hidden, seen
}

public protocol SessionGuard: Sendable {
  var events: AsyncStream<SessionEvent> { get }
  /// Opens the app after some time away. It never stands in for an approval.
  func authenticateOwner(reason: String) async -> Bool
  /// Asks the system for a little time when the app leaves the screen. What it returns gives that back, and has to be
  /// called. `ended` is told when the time runs out before.
  @MainActor func stayAwake(ended: @escaping @MainActor () -> Void) -> @MainActor () -> Void
}

extension SessionGuard {
  /// Where the system stops no app that left the screen.
  public func stayAwake(ended: @escaping @MainActor () -> Void) -> @MainActor () -> Void { {} }
}

/// Everything the shared code needs from the platform.
public struct Platform: Sendable {
  public let keys: any KeyVault
  public let mirror: any MirrorVault
  public let notifier: any Notifier
  public let links: any LinkOpener
  public let session: any SessionGuard
  /// The day from which the system does not start this build any more, where there is one.
  public let buildEnds: Date?
  /// Nil where the app never says where it is, as on a Mac.
  public let whereabouts: (any Whereabouts)?
  /// Nil where the app does not reach Apple's Notes, as on a phone.
  public let notes: (any OwnerNotes)?
  /// Nil where the app takes no notes of a meeting, as on a phone.
  public let meetings: (any OwnerMeetings)?
  public let files: (any OwnerFiles)?
  /// Nil on a device that has no alarms of its own.
  public let alarms: (any AlarmSetter)?
  /// Nil where the store can always be opened, as on a Mac.
  public let shelf: (any AnswerShelf)?
  /// Nil where there is no Apple Health, as on a Mac.
  public let health: (any DayNumbers)?
  /// Nil on a device that stays where it is, as a Mac.
  public let home: HomeWatch?

  public init(
    keys: any KeyVault, mirror: any MirrorVault, notifier: any Notifier, links: any LinkOpener,
    session: any SessionGuard, buildEnds: Date? = nil,
    whereabouts: (any Whereabouts)? = nil, notes: (any OwnerNotes)? = nil,
    meetings: (any OwnerMeetings)? = nil, files: (any OwnerFiles)? = nil,
    alarms: (any AlarmSetter)? = nil,
    shelf: (any AnswerShelf)? = nil, health: (any DayNumbers)? = nil, home: HomeWatch? = nil
  ) {
    self.keys = keys
    self.mirror = mirror
    self.notifier = notifier
    self.links = links
    self.session = session
    self.buildEnds = buildEnds
    self.whereabouts = whereabouts
    self.notes = notes
    self.meetings = meetings
    self.files = files
    self.alarms = alarms
    self.shelf = shelf
    self.health = health
    self.home = home
  }
}
