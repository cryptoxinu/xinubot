import Foundation

/// Whether the owner lets this app set alarms that sound also in silent mode.
public enum AlarmPermission: String, Sendable { case allowed, denied, unasked }

/// One alarm as the system gets it.
public struct RealAlarm: Sendable, Equatable {
  public let id: UUID
  public let at: Date
  public let title: String

  public init(id: UUID, at: Date, title: String) {
    self.id = id
    self.at = at
    self.title = title
  }
}

/// Why the system did not take one.
public enum AlarmRefusal: String, Error, Codable, Sendable { case limit, failed }

/// The alarms of the system. A device without them has none of this.
public protocol AlarmSetter: Sendable {
  var records: any AlarmRecords { get }
  func permission() async -> AlarmPermission
  /// The question of the system, which comes once.
  func ask() async -> AlarmPermission
  /// Those that it has. Nil when it does not let this app look.
  func standing() async -> Set<UUID>?
  func set(_ alarm: RealAlarm) async throws(AlarmRefusal)
  func cancel(_ id: UUID) async
}

extension AlarmSetter {
  /// The pairing is over: no alarm of it sounds any more.
  public func forget() async {
    let known = (try? records.read())?.alarms.values.map(\.alarm) ?? []
    for id in Set(known).union(await standing() ?? []) { await cancel(id) }
    try? records.clear()
  }
}

/// What this phone knows of one alarm. It is written before the system is asked and again after it, so a phone that was
/// cut off in between knows that it does not know.
public struct AlarmRecord: Codable, Sendable, Equatable {
  public enum State: String, Codable, Sendable { case setting, set, rang, stopped, gone, refused }

  public let firing: String
  /// The number of the last command that was carried out for this firing.
  public var command: Int
  public let rev: String
  public var alarm: UUID
  public let at: Date
  public var state: State
  public var reason: AlarmRefusal?
  /// The usual notice of the same firing: its id, and where it leads.
  public let notice: String
  public let url: URL
  /// It has the words of the reminder on the screen, as the owner allowed.
  public var showsWords: Bool

  public init(
    firing: String, command: Int, rev: String, alarm: UUID, at: Date, state: State = .setting,
    notice: String, url: URL, showsWords: Bool = false
  ) {
    self.firing = firing
    self.command = command
    self.rev = rev
    self.alarm = alarm
    self.at = at
    self.state = state
    self.notice = notice
    self.url = url
    self.showsWords = showsWords
  }

  /// The usual notice comes under this id a short time after the alarm, unless that was heard.
  public var net: String { "\(notice)-net" }

  /// Heard, or stopped by the owner.
  public var isHeard: Bool { state == .rang || state == .stopped }

  /// Whether the alarm speaks for a push with this number, so that the push makes no sound. A record that only says that
  /// setting had begun counts where the system can be asked and has the alarm. In doubt the push sounds.
  public func speaks(for command: Int, now: Date, standing: Set<UUID>?) -> Bool {
    guard self.command >= command, at <= now else { return false }
    return switch state {
    case .set, .rang, .stopped: true
    case .setting: standing?.contains(alarm) == true
    case .gone, .refused: false
    }
  }
}

/// All that this phone knows of its alarms.
public struct AlarmBook: Codable, Sendable, Equatable {
  /// So long a record stays after its time, for a push that comes late.
  static let keep: TimeInterval = 7 * 24 * 60 * 60

  /// The number of the last statement to the Mac.
  public var said = 0
  /// The highest number of a command that this phone has ever had.
  public var known = 0
  /// By firing.
  public var alarms: [String: AlarmRecord] = [:]

  public init() {}

  public subscript(notice id: String) -> AlarmRecord? { alarms.values.first { $0.notice == id } }

  /// Only a higher number than that of the last command about the firing is new.
  public func isNew(_ command: Int, for firing: String) -> Bool {
    command > (alarms[firing]?.command ?? 0)
  }

  /// The list of the system has the last word on what was set. Nil: it could not be read, and all stays as it was noted.
  public mutating func compare(with standing: Set<UUID>?, now: Date) {
    alarms = alarms.filter { $1.at > now - Self.keep }
    guard let standing else { return }
    for (firing, one) in alarms where one.state == .setting || one.state == .set {
      alarms[firing]?.state =
        if standing.contains(one.alarm) {
          .set
        } else if one.state == .set, one.at <= now {
          .rang
        } else {
          .gone
        }
    }
  }
}

/// Where the book lies: the app writes it, and its notice extension reads it.
public protocol AlarmRecords: Sendable {
  func read() throws -> AlarmBook
  /// All of it or nothing, in one step, as the owner can stop an alarm while the app is at work on another.
  @discardableResult
  func change<Result: Sendable>(_ work: (inout AlarmBook) -> Result) throws -> Result
  func clear() throws
}
