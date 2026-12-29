import Foundation
import Look
import XinuProtocol

/// A file in the app group for one kind of widget. It is there only while the owner has such a widget, and nobody can
/// read it while the phone is locked. The one of the house can be read from the first unlocking on, for its controls work
/// on the locked screen: it says nothing of a door, a lock or an alarm (R-673).
public enum WidgetSurface: String, CaseIterable, Sendable {
  case needsYou = "needs-you"
  case nextTrip = "next-trip"
  case keptViews = "kept-views"
  case house

  /// The kinds of the widgets that read it, as the system knows them.
  public var kinds: Set<String> {
    switch self {
    case .needsYou: ["needs.you"]
    case .nextTrip: ["trip.next"]
    case .keptViews: ["view.small", "view.medium"]
    case .house: ["rooms.small", "rooms.medium", "house.part", "house.lock", "house.scene"]
    }
  }

  fileprivate var protection: Data.WritingOptions {
    self == .house ? .completeFileProtectionUntilFirstUserAuthentication : .completeFileProtection
  }
}

/// A bot as a widget draws it. The picture itself lies beside the files (`SharedFolder.picture`).
public struct ShownBot: Codable, Sendable, Equatable {
  public let slug: Slug
  public let name: String
  public let look: BotLook?

  init(slug: Slug, name: String, look: BotLook?) {
    (self.slug, self.name, self.look) = (slug, name, look)
  }

  public init(_ bot: BotRecord) { self.init(slug: bot.slug, name: bot.name, look: bot.look) }

  public var face: BotFace {
    BotFace(
      slug: slug, name: name, shape: look?.shape, colour: look?.colour,
      picture: look?.gone == true ? nil : look?.picture, small: look?.small)
  }
}

/// Who waits for the owner. Nothing of what they ask stands here, and not how much it is.
public struct NeedsYou: Codable, Sendable, Equatable {
  public enum Kind: String, Codable, Sendable { case approval, question, draft, other }
  public struct Entry: Codable, Sendable, Equatable {
    public let bot: ShownBot
    public let kind: Kind
    public init(bot: ShownBot, kind: Kind) { (self.bot, self.kind) = (bot, kind) }
  }
  public let entries: [Entry]
  /// Somebody else waits too, who is not named outside the app.
  public let hasOthers: Bool
  public init(entries: [Entry], hasOthers: Bool = false) {
    (self.entries, self.hasOthers) = (entries, hasOthers)
  }
}

public struct NextTrip: Codable, Sendable, Equatable {
  /// `flight`, `hotel`, `car` or `other`.
  public let kind: String
  public let start: Date
  /// The clock at that place. Nil: nobody said which it is.
  public let zone: String?
  /// Of a stay often only the day is known.
  public let hasTime: Bool
  public let place: String

  public init(kind: String, start: Date, zone: String?, hasTime: Bool, place: String) {
    (self.kind, self.start, self.zone) = (kind, start, zone)
    (self.hasTime, self.place) = (hasTime, place)
  }
}

/// What the trip widget reads. Without a next part there is no trip ahead, and the widget says so.
public struct TripAhead: Codable, Sendable, Equatable {
  public let next: NextTrip?
  public init(next: NextTrip?) { self.next = next }
}

/// The views that the owner gave to the widgets, each by its name and its bot alone (CHANGES 297). One widget shows one of
/// them, and all are here so that the owner can choose which.
public struct ShownViews: Codable, Sendable, Equatable {
  public struct Entry: Codable, Sendable, Equatable, Identifiable {
    public let id: ViewId
    public let title: String
    public let bot: ShownBot
    public let thread: ThreadId
    public let card: CardId

    public init(id: ViewId, title: String, bot: ShownBot, thread: ThreadId, card: CardId) {
      (self.id, self.title, self.bot, self.thread, self.card) = (id, title, bot, thread, card)
    }
  }
  public let views: [Entry]
  public init(views: [Entry]) { self.views = views }
}

/// What a widget read, with the moment when the app wrote it.
public struct Dated<Content: Codable & Sendable & Equatable>: Codable, Sendable, Equatable {
  public let content: Content
  public let asOf: Date
  public init(_ content: Content, asOf: Date) { (self.content, self.asOf) = (content, asOf) }

  /// After this a widget says of when it is.
  public static var fresh: TimeInterval {
    Content.self == ShownHouse.self ? 15 * 60 : 6 * 60 * 60
  }
  public func isOld(at now: Date) -> Bool { now.timeIntervalSince(asOf) > Self.fresh }
}

extension SharedFolder {
  func file(_ surface: WidgetSurface) -> URL { root.appending(path: "\(surface.rawValue).json") }

  /// Which of them have something here.
  public var written: Set<WidgetSurface> {
    Set(
      WidgetSurface.allCases.filter {
        FileManager.default.fileExists(atPath: file($0).path(percentEncoded: false))
      })
  }

  public func write<Content>(_ content: Dated<Content>, for surface: WidgetSurface) throws {
    let file = file(surface)
    try JSONEncoder().encode(content).write(to: file, options: [.atomic, surface.protection])
    try file.keptFromBackup()
  }

  /// Nil when the app wrote nothing yet, and while the phone is locked.
  public func read<Content>(_ kind: Content.Type, of surface: WidgetSurface) -> Dated<Content>? {
    guard let bytes = try? Data(contentsOf: file(surface)) else { return nil }
    return try? JSONDecoder().decode(Dated<Content>.self, from: bytes)
  }

  public func remove(_ surface: WidgetSurface) throws {
    guard written.contains(surface) else { return }
    try FileManager.default.removeItem(at: file(surface))
  }
}

/// The pictures of the bots that a widget shows, small and each once. They are as locked as the files.
extension SharedFolder {
  private var pictures: URL { root.appending(path: "bot-pictures") }

  private func file(of picture: Sha256) -> URL? {
    guard picture.wholeMatch(of: /[a-f0-9]{64}/) != nil else { return nil }
    return pictures.appending(path: "\(picture).jpg")
  }

  /// Nil when the app laid none there, and while the phone is locked. The widget then shows the drawn face.
  public func picture(_ digest: Sha256) -> Data? {
    file(of: digest).flatMap { try? Data(contentsOf: $0) }
  }

  public func holds(_ picture: Sha256) -> Bool {
    file(of: picture).map {
      FileManager.default.fileExists(atPath: $0.path(percentEncoded: false))
    } ?? false
  }

  public func keep(_ picture: Data, as digest: Sha256) throws {
    guard let file = file(of: digest) else { return }
    try FileManager.default.createDirectory(at: pictures, withIntermediateDirectories: true)
    try picture.write(to: file, options: [.atomic, .completeFileProtection])
    try file.keptFromBackup()
  }

  /// One that no widget shows any more goes at once.
  public func keepOnly(_ wanted: Set<Sha256>) throws {
    let manager = FileManager.default
    guard manager.fileExists(atPath: pictures.path(percentEncoded: false)) else { return }
    guard !wanted.isEmpty else { return try manager.removeItem(at: pictures) }
    for file in try manager.contentsOfDirectory(at: pictures, includingPropertiesForKeys: nil)
    where !wanted.contains(file.deletingPathExtension().lastPathComponent) {
      try manager.removeItem(at: file)
    }
  }
}

extension NextTrip {
  /// A day without its hour lasts to its end.
  public func isOver(at now: Date) -> Bool {
    now > start.addingTimeInterval(hasTime ? 0 : 24 * 60 * 60)
  }

  /// By the clock at that place, never moved to the one of this phone.
  public var when: String {
    let there = zone.flatMap(TimeZone.init(identifier:)) ?? .current
    var style = Date.FormatStyle(timeZone: there).weekday(.abbreviated).day().month(.abbreviated)
    if hasTime { style = style.hour().minute() }
    return start.formatted(style)
  }
}
