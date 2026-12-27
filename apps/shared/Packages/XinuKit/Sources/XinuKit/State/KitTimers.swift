import Foundation
import Observation
import SwiftUI
import XinuProtocol

/// What rings when a timer is over. The app gives one that sets a notice of the system, so that it comes without the
/// host and without the app.
public protocol KitBell: Sendable {
  /// False: the owner does not let the app ring on this device.
  func ring(_ id: String, title: String, body: String, at date: Date) async -> Bool
  func silence(_ ids: [String]) async
  /// The ids of those that did not ring yet.
  func waiting() async -> [String]
}

/// The timers that the owner started, on this device alone. They go on while no view is seen, and after a new start of
/// the app those that still have to ring are found again by their notices.
@MainActor @Observable
public final class KitTimers {
  struct Key: Hashable, Sendable {
    let view: ViewId
    let block: BlockId
  }
  enum Stand: Equatable, Sendable {
    case runs(until: Date, of: Double)
    case rests(left: Double, of: Double)
  }

  private(set) var stands: [Key: Stand] = [:]
  /// Those that run and cannot ring, so that the view says it.
  private(set) var silent: Set<Key> = []
  @ObservationIgnored private let bell: (any KitBell)?
  /// One after the other: a quick second tap may not overtake the first.
  @ObservationIgnored private var last: Task<Void, Never>?

  public nonisolated static let prefix = "timer:"

  public init(_ bell: (any KitBell)? = nil) { self.bell = bell }

  /// After a new start of the app.
  public func recover() async {
    for id in await bell?.waiting() ?? [] {
      guard let (key, stand) = Self.read(id), stands[key] == nil else { continue }
      stands[key] = stand
    }
  }

  func start(_ key: Key, seconds: Double, of whole: Double, title: String, body: String, now: Date)
  {
    run(key, until: now.addingTimeInterval(seconds), of: whole, title: title, body: body)
  }

  /// Rings at a moment that the view names.
  func run(_ key: Key, until: Date, of whole: Double, title: String, body: String) {
    let old = ids(key)
    let stand = Stand.runs(until: until, of: whole)
    stands[key] = stand
    silent.remove(key)
    let id = Self.id(key, until, whole)
    then { [weak self, bell] in
      await bell?.silence(old.filter { $0 != id })
      let rings = await bell?.ring(id, title: title, body: body, at: until) ?? false
      guard let self, !rings, self.stands[key] == stand else { return }
      self.silent.insert(key)
    }
  }

  func pause(_ key: Key, now: Date) {
    guard case .runs(let until, let whole)? = stands[key] else { return }
    quiet(key)
    let left = until.timeIntervalSince(now)
    stands[key] = left > 0 ? .rests(left: left, of: whole) : nil
  }

  func stop(_ key: Key) {
    quiet(key)
    stands[key] = nil
  }

  private func quiet(_ key: Key) {
    let old = ids(key)
    silent.remove(key)
    then { [bell] in await bell?.silence(old) }
  }

  private func then(_ work: @escaping @MainActor () async -> Void) {
    last = Task { [last] in
      await last?.value
      await work()
    }
  }

  /// When the bell has heard all that was tapped.
  func settled() async { await last?.value }

  private func ids(_ key: Key) -> [String] {
    guard case .runs(let until, let whole)? = stands[key] else { return [] }
    return [Self.id(key, until, whole)]
  }

  // MARK: The id of a notice says all that is needed to go on

  nonisolated static func id(_ key: Key, _ until: Date, _ whole: Double) -> String {
    let (end, length) = (Rules.whole(until.timeIntervalSince1970), Rules.whole(whole))
    return "\(prefix)\(key.view):\(key.block):\(end):\(length)"
  }

  nonisolated static func read(_ id: String) -> (Key, Stand)? {
    guard id.hasPrefix(prefix) else { return nil }
    // No id of a view or of a block has a colon.
    let parts = id.dropFirst(prefix.count).split(separator: ":", omittingEmptySubsequences: false)
    guard parts.count == 4, let end = Double(parts[2]), let whole = Double(parts[3]) else {
      return nil
    }
    return (
      Key(view: String(parts[0]), block: String(parts[1])),
      .runs(until: Date(timeIntervalSince1970: end), of: whole)
    )
  }
}

extension EnvironmentValues {
  /// Nil in a picture and in a test: a timer then lives as long as its view.
  @Entry public var kitTimers: KitTimers?
}
