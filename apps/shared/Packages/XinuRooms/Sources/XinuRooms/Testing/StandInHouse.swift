#if DEBUG
  import Foundation
  import Observation
  import XinuProtocol
  import XinuSync

  /// A house without a server, for tests and pictures: every answer waits until it is given.
  @MainActor @Observable
  public final class StandInHouse: HouseHost {
    public var link: LinkState = .live
    @ObservationIgnored public var view: HouseView
    @ObservationIgnored public var kept: HouseView?
    @ObservationIgnored public private(set) var acts: [(part: PartId, setting: HouseSetting)] = []
    @ObservationIgnored public private(set) var reads = 0
    @ObservationIgnored public private(set) var changes: [(part: PartId, body: JSONObject)] = []
    @ObservationIgnored public private(set) var codes: [String?] = []
    @ObservationIgnored public private(set) var putAway: [String] = []
    @ObservationIgnored public private(set) var removed: [String] = []
    /// How an act ends. Nil: it waits.
    @ObservationIgnored public var ending: Result<HouseActOutcome.Result, HouseError>?
    /// The same, word for word.
    @ObservationIgnored public var answer: HouseActAnswer?
    /// Each next reading fails while this is above zero.
    @ObservationIgnored public var failures = 0
    /// Reads wait until this is off.
    @ObservationIgnored public var holdsReads = false
    /// The id of each request to add a device.
    @ObservationIgnored public private(set) var pairs: [UUID] = []
    /// So the next of them fail, in order.
    @ObservationIgnored public var pairFails: [HouseError] = []
    @ObservationIgnored public var pairing = HousePairAnswer(state: .added, words: "Added.")
    /// What a change says that it changed as well.
    @ObservationIgnored public var also: String?
    @ObservationIgnored public var checked: Result<HousePart, HouseError> = .failure(.noWord)
    @ObservationIgnored public var checkedAt = SampleHouse.evening + 2000
    @ObservationIgnored private let feed = HouseFeed()

    public init(_ view: HouseView) { self.view = view }

    public var houseNews: AsyncStream<HouseNews> { feed.news }
    public func say(_ news: HouseNews) { feed.say(news) }

    /// What a device says now goes out as the daemon sends it.
    public func tell(
      _ part: PartId, _ change: (inout HousePart) -> Void, at: Millis = SampleHouse.evening + 1000
    ) {
      guard let index = view.parts.firstIndex(where: { $0.id == part }) else { return }
      change(&view.parts[index])
      let now = view.parts[index]
      say(
        .now(
          HouseNow(
            parts: [
              HousePartNow(
                id: part, reach: now.reach, since: now.since, state: now.state, asked: now.asked)
            ], line: "", on: 0), at: at))
    }

    public func readHouse() async throws -> HouseView {
      reads += 1
      let now = view
      while holdsReads { try await Task.sleep(for: .milliseconds(1)) }
      guard link.isLive else { throw HouseError.notSent }
      guard failures == 0 else {
        failures -= 1
        throw HouseError.noWord
      }
      return now
    }
    public func keptHouse() async -> HouseView? { kept }
    public func keep(_ house: HouseView) async { kept = house }

    public func act(_ part: PartId, _ setting: HouseSetting) async throws -> HouseActAnswer {
      acts.append((part, setting))
      while ending == nil, answer == nil { try await Task.sleep(for: .milliseconds(1)) }
      if let answer { return answer }
      let result = try ending!.get()
      return HouseActAnswer(
        outcomes: [HouseActOutcome(part: part, result: result, at: SampleHouse.evening + 500)])
    }
    public func check(_ part: PartId) async throws -> HouseReadAnswer {
      HouseReadAnswer(part: try checked.get(), asOf: checkedAt)
    }
    public func change(_ part: PartId, _ change: JSONObject) async throws -> String? {
      changes.append((part, change))
      return also
    }
    /// The houses in which somebody looked, and into which something was added.
    public private(set) var places: [DeviceId?] = []
    public func findDevices(in home: DeviceId?) async throws -> Millis {
      places.append(home)
      return view.asOf + 30_000
    }
    public func pair(
      candidate: String?, code: String?, as op: UUID, in home: DeviceId?
    ) async throws -> HousePairAnswer {
      codes.append(code)
      pairs.append(op)
      places.append(home)
      if !pairFails.isEmpty { throw pairFails.removeFirst() }
      return pairing
    }
    public func putAway(candidate key: String) async throws { putAway.append(key) }
    public func removeDevice(_ id: String) async throws -> HouseRemoveAnswer {
      removed.append(id)
      return HouseRemoveAnswer(removed: [id], answered: true)
    }
  }
#endif
