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
    /// What was asked of a room, a scene or a group, by its id.
    @ObservationIgnored public private(set) var groupActs:
      [(group: HouseGroupId, setting: HouseSetting)] = []
    @ObservationIgnored public private(set) var arranged: [(id: String, body: JSONObject)] = []
    @ObservationIgnored public private(set) var saved: [String] = []
    /// The house of each of them. Nil: that of the server.
    @ObservationIgnored public private(set) var savedIn: [DeviceId?] = []
    /// So a change of a room, a scene or a group fails.
    @ObservationIgnored public var arrangeFails: HouseError?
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
    /// The looks at cameras that were asked for, those that were said to be open still, and those that were closed.
    @ObservationIgnored public var lookScreen: String? = "foreground"
    @ObservationIgnored public private(set) var looks:
      [(part: PartId, rev: Int, id: String, screen: String)] = []
    @ObservationIgnored public private(set) var kepts: [String] = []
    @ObservationIgnored public private(set) var closed: [String] = []
    @ObservationIgnored public var looking: Result<HouseLookAnswer.Refused?, HouseError> =
      .success(nil)
    /// How the word that the view is open ends.
    @ObservationIgnored public var keeping: HouseError?
    @ObservationIgnored var keepWait: CheckedContinuation<Void, Never>?
    @ObservationIgnored var holdsKeep = false
    @ObservationIgnored var lookUntil = SampleHouse.evening + 300_000
    @ObservationIgnored let feed = HouseFeed()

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
    /// What was signed, and whether the owner does it. While it is nil the face is not there yet.
    @ObservationIgnored public private(set) var opened:
      [(name: String, setting: HouseSetting, reason: String)] = []
    @ObservationIgnored public var signs: Bool? = true
    public var canApprove = true
    public func open(
      _ part: PartId, named name: String, _ setting: HouseSetting, reason: String, card: CardId?,
      onSigned: @MainActor () -> Void
    ) async throws -> HouseActAnswer {
      while signs == nil { try await Task.sleep(for: .milliseconds(1)) }
      guard signs == true else { throw WorkspaceError.notSigned }
      onSigned()
      opened.append((name, setting, reason))
      while ending == nil { try await Task.sleep(for: .milliseconds(1)) }
      return HouseActAnswer(
        outcomes: [
          HouseActOutcome(part: part, result: try ending!.get(), at: SampleHouse.evening + 500)
        ])
    }
    /// The networks that were called home, and those that are none. `signs` as above.
    @ObservationIgnored public private(set) var homes: [HouseNetwork] = []
    @ObservationIgnored public private(set) var noHomes: [HouseNetwork] = []
    /// So a word on the network is not taken.
    @ObservationIgnored public var homeFails: HouseError?
    public func isHome(_ network: HouseNetwork, reason: String) async throws {
      guard signs == true else { throw WorkspaceError.notSigned }
      if let homeFails { throw homeFails }
      homes.append(network)
      (view.place, view.network, view.homeMark) = (.here, nil, network.mark)
    }
    public func forgetHome(_ mark: String) async throws {
      guard view.homeMark == mark, var network = homes.last else { throw HouseError.notSent }
      network.asks = .no
      (view.place, view.network, view.homeMark) = (.away, network, nil)
    }
    public func isNoHome(_ network: HouseNetwork) async throws {
      if let homeFails { throw homeFails }
      noHomes.append(network)
      view.network?.asks = .no
    }
    public func check(_ part: PartId) async throws -> HouseReadAnswer {
      HouseReadAnswer(part: try checked.get(), asOf: checkedAt)
    }
    public func change(_ part: PartId, _ change: JSONObject) async throws -> String? {
      changes.append((part, change))
      return also
    }
    public func act(group: HouseGroupId, _ setting: HouseSetting) async throws -> HouseActAnswer {
      groupActs.append((group, setting))
      while ending == nil, answer == nil { try await Task.sleep(for: .milliseconds(1)) }
      if let answer { return answer }
      let result = try ending!.get()
      let parts = view.groups.first { $0.id == group }?.members.map(\.part) ?? []
      return HouseActAnswer(
        outcomes: parts.map {
          HouseActOutcome(part: $0, result: result, at: SampleHouse.evening + 500)
        })
    }
    public func saveScene(_ name: String, in home: DeviceId?) async throws -> HouseSceneAnswer {
      saved.append(name)
      savedIn.append(home)
      if let arrangeFails { throw arrangeFails }
      let group = HouseGroup(
        id: "grp_\(SampleHouse.ulid(900 + saved.count))", name: name, kind: .scene, members: [])
      view.groups.append(group)
      return HouseSceneAnswer(group: group, words: "\(name) is saved.")
    }
    public func change(room: RoomId, _ change: JSONObject) async throws -> String? {
      arranged.append((room, change))
      if let arrangeFails { throw arrangeFails }
      guard let index = view.rooms.firstIndex(where: { $0.id == room }) else { return nil }
      if case .string(let name)? = change["name"] { view.rooms[index].name = name }
      if case .integer(let order)? = change["order"] { view.rooms[index].order = Int(order) }
      return also
    }
    public func change(group: HouseGroupId, _ change: JSONObject) async throws -> String? {
      arranged.append((group, change))
      if let arrangeFails { throw arrangeFails }
      return also
    }
    public func remove(group: HouseGroupId) async throws {
      if let arrangeFails { throw arrangeFails }
      view.groups.removeAll { $0.id == group }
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
    public func frames(
      of look: String, onEnd: @escaping @MainActor (HouseFrame.Over?) -> Void
    ) -> AsyncStream<HouseFrame> {
      feed.frames(of: look, onEnd: onEnd)
    }
    public func show(_ frame: HouseFrame) { feed.show(frame) }
    public func look(
      _ part: PartId, rev: Int, view: String, id: String, screen: String
    ) async throws -> HouseLookAnswer {
      looks.append((part, rev, id, screen))
      if let refused = try looking.get() { return HouseLookAnswer(refused: refused) }
      return HouseLookAnswer(id: id, until: lookUntil)
    }
    public func lookTime() async -> Millis? { SampleHouse.evening }
    public func keepLooking(_ id: String) async throws {
      kepts.append(id)
      if holdsKeep { await withCheckedContinuation { keepWait = $0 } }
      if let keeping { throw keeping }
    }
    public func endLook(_ id: String) async { closed.append(id) }
    public func removeDevice(_ id: String) async throws -> HouseRemoveAnswer {
      removed.append(id)
      return HouseRemoveAnswer(removed: [id], answered: true)
    }
  }
#endif
