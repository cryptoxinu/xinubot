import Foundation

/// What a phone says of its owner: never where they are, only whether that is at home.
public enum HomeWord: String, Codable, Sendable {
  case home, away
  /// It does not watch any more, or may not.
  case unknown
}

/// Around where the owner lives. It stays on the phone.
public struct HomePlace: Codable, Sendable, Equatable {
  public let lat: Double
  public let lon: Double
  /// In metres. The system watches nothing smaller well.
  public let radius: Double
  public static let usual = 150.0

  public init(lat: Double, lon: Double, radius: Double = HomePlace.usual) {
    (self.lat, self.lon, self.radius) = (lat, lon, radius)
  }
}

/// What this phone knows of coming and going. It can be read while the phone is locked, as it is in a pocket.
public struct HomeBook: Codable, Sendable, Equatable {
  public struct Said: Codable, Sendable, Equatable {
    public let word: HomeWord
    public let at: Date

    public let home: String?
    public init(_ word: HomeWord, at: Date, home: String? = nil) {
      (self.word, self.at, self.home) = (word, at, home)
    }
  }
  /// Nil: the owner has not turned this on.
  public var place: HomePlace?
  /// How it is.
  public var now: Said?
  /// What the server has had of it last.
  public var told: Said?

  public init(place: HomePlace? = nil, now: Said? = nil, told: Said? = nil) {
    (self.place, self.now, self.told) = (place, now, told)
  }
}

public protocol HomeRecords: Sendable {
  func read() throws -> HomeBook
  func write(_ book: HomeBook) throws
  func clear() throws
}

/// How far the owner lets this app see that they come and go.
public enum HomePermission: Sendable, Equatable {
  case unasked
  /// Only while the app is open, and nobody opens it on the doorstep.
  case whileOpen
  /// Only roughly: that tells no house from the next.
  case rough
  case always
  case refused
}

public enum HomeNews: Sendable, Equatable {
  /// `at`: when the system noticed it.
  case crossed(HomeWord, at: Date)
  case permission(HomePermission)
}

/// The system's watch over one place, which goes on while the app is closed.
@MainActor public protocol HomeRegion: AnyObject, Sendable {
  var permission: HomePermission { get }
  /// The questions of the system. What the owner answers to the last one can come later, as news.
  func ask() async -> HomePermission
  /// Where this phone is now, near enough to tell a house. Nil when it does not find out.
  func find() async -> Here?
  /// Nil ends it.
  func watch(_ place: HomePlace?)
  /// Has one listener, from the start of the app on.
  var news: AsyncStream<HomeNews> { get }
  /// The system wakes the app for a moment only. It is not laid to rest while this goes on, for as long as the system
  /// lets it.
  func awake(_ work: @MainActor () async -> Void) async
  /// Where the owner allows it after all.
  func openSettings()
}

/// Both parts of it, on a device that goes where its owner goes.
public struct HomeWatch: Sendable {
  public let region: any HomeRegion
  public let records: any HomeRecords

  public init(region: any HomeRegion, records: any HomeRecords) {
    self.region = region
    self.records = records
  }
}
