import Foundation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// Where a talk stands: in the list, on top of it, asleep until a day, or put away. The Mac keeps it, so it is the same
/// on every device.
enum TalkShelf {
  enum Move: Equatable {
    case pin, unpin, putAway, bringBack, wake
    /// `2027-01-19`.
    case sleep(until: String)
  }

  static func mutation(_ move: Move, _ thread: ThreadId) -> Mutation {
    put(thread, fields(move))
  }

  /// What brings it back to where it stood. A talk that is put away loses its pin, and gets it again.
  @MainActor static func undo(
    _ move: Move, of thread: ThreadRecord, from host: any StageHost
  ) async throws -> Mutation {
    switch move {
    case .pin: return mutation(.unpin, thread.id)
    case .unpin: return mutation(.pin, thread.id)
    case .putAway, .sleep, .wake:
      if let until = thread.asleepUntil {
        let morning = try await sleepDay(until, from: host)
        var previous = fields(.sleep(until: morning))
        if move == .putAway { previous["pinned"] = .bool(thread.pinnedAt != nil) }
        return put(thread.id, previous)
      }
      return backInList(thread.id, isPinned: thread.pinnedAt != nil)
    case .bringBack: return mutation(.putAway, thread.id)
    }
  }

  /// The Mac takes a day, not an instant. Its usage report names the owner's clock. Read only
  /// that field, and offer no Undo if eight on that clock would give a different wake time.
  @MainActor private static func sleepDay(_ until: Millis, from host: any StageHost) async throws
    -> String
  {
    struct Clock: Decodable { let zone: String }
    let data = try await host.read("/usage")
    let clock = try JSONDecoder().decode(Clock.self, from: data)
    guard let zone = TimeZone(identifier: clock.zone) else { throw DaemonError.unreadable }
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = zone
    let date = Date(millis: until)
    guard calendar.date(bySettingHour: 8, minute: 0, second: 0, of: date) == date else {
      throw DaemonError.unreadable
    }
    return day(date, in: zone)
  }

  static func backInList(_ thread: ThreadId, isPinned: Bool) -> Mutation {
    put(thread, ["place": .string("list"), "pinned": .bool(isPinned)])
  }

  private static func put(_ thread: ThreadId, _ fields: JSONObject) -> Mutation {
    Mutation(kind: .other, route: "PUT /threads/\(thread)/place", body: fields)
  }

  private static func fields(_ move: Move) -> JSONObject {
    switch move {
    case .pin: ["pinned": .bool(true)]
    case .unpin: ["pinned": .bool(false)]
    case .putAway: ["place": .string("away")]
    case .bringBack, .wake: ["place": .string("list")]
    case .sleep(let until): ["place": .string("asleep"), "until": .string(until)]
    }
  }

  static func day(_ date: Date, in zone: TimeZone = .current) -> String {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = zone
    let part = calendar.dateComponents([.year, .month, .day], from: date)
    return String(format: "%04d-%02d-%02d", part.year ?? 0, part.month ?? 0, part.day ?? 0)
  }

  // MARK: In words

  static func words(_ move: Move) -> String {
    switch move {
    case .pin: "The talk stands on top now."
    case .unpin: "The talk is no longer on top."
    case .putAway: "The talk is put away."
    case .bringBack: "The talk is back in the list."
    case .wake: "The talk is awake."
    case .sleep: "The talk sleeps. It comes back by itself."
    }
  }

  static func sleeps(until: Millis, now: Date) -> String {
    let date = Date(millis: until)
    let day = date.formatted(.dateTime.weekday(.wide).day().month(.wide))
    let calendar = Calendar.current
    if let tomorrow = calendar.date(byAdding: .day, value: 1, to: now),
      calendar.isDate(date, inSameDayAs: tomorrow)
    {
      return "Asleep until tomorrow"
    }
    return calendar.isDate(date, inSameDayAs: now) ? "Asleep until today" : "Asleep until \(day)"
  }

  /// Why a talk is not put away. Nothing that asks for the owner may go out of their sight.
  static func problem(_ error: any Error) -> String {
    guard case DaemonError.refused(let body) = error, body.code == .conflict,
      case .string(let reason)? = body.details?["reason"]
    else { return Words.problem(error) }
    switch reason {
    case "at_work":
      return "Something is still being done in this talk. Wait for it, or stop it."
    case "waits":
      var count = 1
      if case .integer(let number)? = body.details?["count"] { count = Int(number) }
      return count == 1
        ? "Something in this talk still waits for you."
        : "\(count) things in this talk still wait for you."
    default: return Words.problem(error)
    }
  }
}

extension Stage {
  /// At once or not at all, for the Mac may say no. Returns whether it stands there now.
  @discardableResult
  func move(_ thread: ThreadRecord, _ move: TalkShelf.Move) async -> Bool {
    do { _ = try await host.now(TalkShelf.mutation(move, thread.id)) } catch is CancellationError {
      return false
    } catch {
      problem = TalkShelf.problem(error)
      return false
    }
    let line = DoneLine(TalkShelf.words(move))
    done = line
    do {
      let undo = try await TalkShelf.undo(move, of: thread, from: host)
      if done?.id == line.id { done = DoneLine(line.words, undo: undo) }
    } catch {
      // The move already took effect. A late answer must not replace a newer action.
      if done?.id == line.id {
        done = DoneLine("\(line.words) The old wake time could not be checked.")
      }
    }
    return true
  }
}
