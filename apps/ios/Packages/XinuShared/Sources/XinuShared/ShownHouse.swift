import Foundation
import Look

/// The house as its widgets and controls draw it. What a door, a lock or an alarm says is not in it: whoever goes to bed
/// on that has to have it from the thing itself, in the app.
public struct ShownHouse: Codable, Sendable, Equatable {
  public enum Act: String, Codable, Sendable { case switches, locks, none }
  public enum State: String, Codable, Sendable { case on, off, silent, unknown }

  public struct Part: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public let name: String
    public let room: String?
    public let symbol: String
    public let line: String
    public let state: State
    public let isOn: Bool
    public let act: Act

    public init(
      id: String, name: String, room: String? = nil, symbol: String, line: String = "",
      state: State = .off, isOn: Bool = false, act: Act
    ) {
      (self.id, self.name, self.room, self.symbol) = (id, name, room, symbol)
      (self.line, self.state, self.isOn, self.act) = (line, state, isOn, act)
    }

    public var look: KindDisc.Look {
      switch state {
      case .on: .on
      case .off: .off
      case .silent: .silent
      case .unknown: .unknown
      }
    }
  }

  public struct Scene: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public let name: String
    public init(id: String, name: String) { (self.id, self.name) = (id, name) }
  }

  /// Why the last tap did nothing. A widget has no other place to say it.
  public struct Trouble: Codable, Sendable, Equatable {
    public let words: String
    public let until: Date
    /// What the tap was for. Without one it was for no single thing, as with a scene.
    public let part: String?
    public init(_ words: String, until: Date, part: String? = nil) {
      (self.words, self.until, self.part) = (words, until, part)
    }
  }

  /// First those that the owner uses most.
  public let parts: [Part]
  public let scenes: [Scene]
  public let trouble: Trouble?

  public init(parts: [Part], scenes: [Scene], trouble: Trouble? = nil) {
    (self.parts, self.scenes, self.trouble) = (parts, scenes, trouble)
  }

  public func said(at now: Date) -> Trouble? { trouble.flatMap { $0.until > now ? $0 : nil } }
  /// For what shows one thing alone: only what went wrong with that very thing.
  public func said(of part: String, at now: Date) -> Trouble? {
    said(at: now).flatMap { $0.part == part ? $0 : nil }
  }
  public func with(_ trouble: Trouble?) -> ShownHouse {
    ShownHouse(parts: parts, scenes: scenes, trouble: trouble)
  }
}
