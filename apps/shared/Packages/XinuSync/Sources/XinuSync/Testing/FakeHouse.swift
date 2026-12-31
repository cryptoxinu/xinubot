#if DEBUG
  import Foundation
  import XinuProtocol

  /// The devices of the fake daemon. It answers as the house of the real one does: an act shows at once as asked for,
  /// and as so only when the device has said it.
  public struct FakeHouse: Sendable {
    public var view: HouseView
    /// These never answer.
    public var silent: Set<PartId> = []
    /// These locks jam.
    public var jams: Set<PartId> = []
    /// These say yes and nothing more. After `patience` nobody knows how they are.
    public var stays: Set<PartId> = []
    public var patience: Duration = .seconds(30)
    /// While this is on, each act is on its way and does not get here.
    public var holdsActs = false
    /// The acts that are on their way.
    public fileprivate(set) var waiting = 0
    /// So long a device needs.
    public var delay: Duration = .zero
    /// What each code adds. Any other code is a wrong one.
    public var codes: [String: HousePart] = [:]
    /// So many questions about an adding hear that it is still under way.
    public var stillPairing = 0
    /// The ids of the addings that were asked for.
    public fileprivate(set) var pairs: Set<String> = []
    /// What was asked of the devices, in order.
    public fileprivate(set) var acts: [HouseActRequest] = []
    /// What was signed for one act, in order, and the cards that asked for it.
    public fileprivate(set) var opened: [OwnerHouseAct] = []
    public fileprivate(set) var openedOn: [CardId] = []
    public fileprivate(set) var changes: [(route: String, body: JSONObject)] = []
    public fileprivate(set) var reads = 0
    /// The looks at cameras that were asked for, and every other word on one, in order.
    public fileprivate(set) var looks: [HouseLookRequest] = []
    public fileprivate(set) var lookWords: [String] = []
    fileprivate var answers: [String: Data] = [:]

    public init(_ view: HouseView) { self.view = view }
  }

  extension FakeDaemon {
    func answerHouse(
      _ method: String, _ words: [String], _ body: Data, _ device: DeviceId
    ) async throws -> Data {
      guard house != nil else { throw refusal(.notFound) }
      if method == "GET" {
        house?.reads += 1
        house?.view.asOf = time
        return try encodedHouse(house!.view)
      }
      // No mutations: they have no id of an operation, and nothing of them is kept.
      if words.count > 1, words[1] == "look" { return try look(method, words, body) }
      let fields = try JSONDecoder().decode(JSONObject.self, from: body)
      guard case .string(let op)? = fields["clientOpId"] else { throw refusal(.invalidArgument) }
      if let stored = house?.answers["\(device) \(op)"] { return stored }
      let answer: Data
      switch words.last ?? "" {
      case "act":
        answer = try encodedHouse(
          await act(JSONDecoder().decode(HouseActRequest.self, from: body)))
      case "signed": answer = try encodedHouse(await open(fields, device))
      case "read":
        guard case .string(let id)? = fields["part"], let part = part(id) else {
          throw refusal(.notFound)
        }
        if house?.silent.contains(id) == true { throw refusal(.houseNoAnswer) }
        tell(id) { if $0.reach != .ok { ($0.reach, $0.since) = (.ok, $1) } }
        answer = try encodedHouse(HouseReadAnswer(part: self.part(id) ?? part, asOf: time))
      case "find": answer = try encodedHouse(HouseFindAnswer(until: time + 30_000))
      case "pair":
        house?.pairs.insert(op)
        if house!.stillPairing > 0 {
          house!.stillPairing -= 1
          return try encodedHouse(HousePairAnswer(state: .pairing, words: "Adding it."))
        }
        answer = try encodedHouse(add(JSONDecoder().decode(HousePairRequest.self, from: body)))
      default:
        answer = try change("\(method) /\(words.joined(separator: "/"))", words, fields, device)
      }
      house?.answers["\(device) \(op)"] = answer
      return answer
    }

    private func look(_ method: String, _ words: [String], _ body: Data) throws -> Data {
      guard words.count == 2 else {
        house?.lookWords.append("\(method) /\(words.joined(separator: "/"))")
        return Data("{}".utf8)
      }
      let request = try JSONDecoder().decode(HouseLookRequest.self, from: body)
      house?.looks.append(request)
      guard let camera = part(request.part)?.look, camera.picture, camera.rev == request.partRev
      else { return try encodedHouse(HouseLookAnswer(refused: .conflict)) }
      return try encodedHouse(HouseLookAnswer(id: request.requestId, until: time + 300_000))
    }

    /// A piece of a look, as the stream brings it.
    public func show(_ frame: HouseFrame) {
      say(LiveFrame(at: time, payload: .houseFrame(frame)))
    }

    private var time: Millis { now().millis }

    private func encodedHouse(_ value: some Encodable) throws -> Data {
      try JSONEncoder().encode(value)
    }

    private func part(_ id: PartId) -> HousePart? { house?.view.parts.first { $0.id == id } }

    private func act(_ request: HouseActRequest) async throws -> HouseActAnswer {
      if house?.holdsActs == true { house?.waiting += 1 }
      while house?.holdsActs == true { try await Task.sleep(for: .milliseconds(5)) }
      if let until = request.until, time > until { throw refusal(.houseTooLate) }
      house?.acts.append(request)
      if let group = request.group { return try await act(all: group, request) }
      guard let id = request.part, let part = part(id) else { throw refusal(.notFound) }
      let isLocking = request.ability == .lock && request.value == .string("locked")
      guard part.class != .guarded || isLocking else {
        return HouseActAnswer(
          outcomes: [HouseActOutcome(part: id, result: .refused, at: time)], code: .houseRefused)
      }
      let before = part
      // Of a lock is never said that it is so before it says so itself. What is asked stands beside it.
      if isLocking {
        tell(id) { part, _ in
          part.asked = HouseSetting(ability: request.ability, value: request.value)
        }
      } else {
        set(id, request, .assumed)
      }
      try? await Task.sleep(for: house?.delay ?? .zero)
      if isLocking, let ended = lockEnds(part) { return ended }
      if house?.silent.contains(id) == true {
        tell(id) {
          $0 = before
          // A lock that was asked and says nothing may be open or locked.
          ($0.reach, $0.since) = (isLocking ? .unconfirmed : .noAnswer, $1)
        }
        return HouseActAnswer(
          outcomes: [HouseActOutcome(part: id, result: .noAnswer, at: time)], code: .houseNoAnswer)
      }
      set(id, request, .set)
      return HouseActAnswer(outcomes: [HouseActOutcome(part: id, result: .confirmed, at: time)])
    }

    /// One signature is one act, and the server and the program of the house each count its half minute.
    private func open(_ fields: JSONObject, _ device: DeviceId) async throws -> HouseActAnswer {
      guard case .houseAct(let body) = try owner(fields, [.houseAct], device) else {
        throw refusal(.approvalMismatch)
      }
      guard let part = part(body.part) else { throw refusal(.notFound) }
      guard part.name == body.name else { throw refusal(.conflict) }
      guard time < body.at + 30_000 else { throw refusal(.approvalExpired) }
      house?.opened.append(body)
      if case .string(let card)? = fields["card"] { house?.openedOn.append(card) }
      if house?.holdsActs == true { house?.waiting += 1 }
      while house?.holdsActs == true { try await Task.sleep(for: .milliseconds(5)) }
      let ability = HouseAbility(rawValue: body.ability)
      let setting = HouseSetting(ability: ability, value: body.value)
      tell(part.id) { part, _ in part.asked = setting }
      try? await Task.sleep(for: house?.delay ?? .zero)
      tell(part.id) { part, at in
        part.state.removeAll { $0.ability == ability }
        part.state.append(HouseState(ability: ability, value: body.value, at: at, source: .told))
        part.asked = nil
      }
      return HouseActAnswer(
        outcomes: [HouseActOutcome(part: part.id, result: .confirmed, at: time)])
    }

    /// Each thing of a group takes the one value, and each of a scene its own.
    private func act(
      all id: HouseGroupId, _ request: HouseActRequest
    ) async throws -> HouseActAnswer {
      guard let group = house?.view.groups.first(where: { $0.id == id }) else {
        throw refusal(.notFound)
      }
      try? await Task.sleep(for: house?.delay ?? .zero)
      var outcomes: [HouseActOutcome] = []
      for member in group.members {
        let isSilent = house?.silent.contains(member.part) == true
        let one = HouseSetting(ability: request.ability, value: request.value)
        for setting in member.set ?? [one] {
          var asked = request
          (asked.ability, asked.value) = (setting.ability, setting.value)
          if !isSilent { set(member.part, asked, .set) }
          outcomes.append(
            HouseActOutcome(
              part: member.part, result: isSilent ? .noAnswer : .confirmed, at: time))
        }
      }
      return HouseActAnswer(outcomes: outcomes)
    }

    /// How a lock ends that does not lock, in the words of the house.
    private func lockEnds(_ part: HousePart) -> HouseActAnswer? {
      let id = part.id
      let plain = part.name.prefix(1).lowercased() + part.name.dropFirst()
      // A name that the lock gave itself stands in quotation marks.
      let isOwn = part.nameBy == .device
      let name = isOwn ? "“\(part.name)”" : "the \(plain)"
      if house?.jams.contains(id) == true {
        tell(id) {
          $0.state = [HouseState(ability: .lock, value: .string("jammed"), at: $1, source: .told)]
          $0.asked = nil
        }
        let words = "\(isOwn ? name : "The \(plain)") is jammed. It did not lock."
        return HouseActAnswer(
          outcomes: [HouseActOutcome(part: id, result: .failed, at: time, words: words)],
          code: .houseRefused, words: words)
      }
      guard house?.stays.contains(id) == true else { return nil }
      let patience = house?.patience ?? .zero
      Task {
        try? await Task.sleep(for: patience)
        tell(id) {
          guard $0.asked != nil else { return }
          ($0.asked, $0.reach, $0.since) = (nil, .unconfirmed, $1)
        }
      }
      return HouseActAnswer(
        outcomes: [
          HouseActOutcome(
            part: id, result: .init(rawValue: "sent"), at: time, words: "Locking \(name) ...")
        ])
    }

    private func set(_ id: PartId, _ request: HouseActRequest, _ source: HouseState.Source) {
      let state = HouseState(
        ability: request.ability,
        value: source == .set
          ? Self.told(request, before: part(id)?.state.first { $0.ability == request.ability })
          : request.value, at: time, source: source)
      tell(id) { part, _ in
        part.state.removeAll { $0.ability == state.ability }
        part.state.append(state)
        part.asked = nil
      }
    }

    /// A blind tells its place and a speaker what it plays, whatever word asked for it.
    private static func told(_ request: HouseActRequest, before: HouseState?) -> JSONValue {
      var fields: JSONObject = if case .object(let fields)? = before?.value { fields } else { [:] }
      switch (request.ability, request.value) {
      case (.cover, let place):
        if case .integer = place { fields["position"] = place }
        fields["moving"] = .bool(false)
      case (.media, .string): fields["play"] = request.value
      case (.media, .object(let new)): fields.merge(new) { $1 }
      default: return request.value
      }
      return .object(fields)
    }

    /// A device says something of itself.
    public func tell(_ id: PartId, _ change: @Sendable (inout HousePart, Millis) -> Void) {
      guard let index = house?.view.parts.firstIndex(where: { $0.id == id }) else { return }
      change(&house!.view.parts[index], time)
      let part = house!.view.parts[index]
      sayNow([
        HousePartNow(
          id: id, reach: part.reach, since: part.since, state: part.state, asked: part.asked)
      ])
    }

    private func sayNow(_ parts: [HousePartNow], again: Bool? = nil) {
      let now = HouseNow(parts: parts, line: house?.view.line ?? "", on: 0, again: again)
      say(LiveFrame(at: time, payload: .houseNow(now)))
    }

    /// A part, a room or a candidate came or went.
    public func houseChanged(_ change: @Sendable (inout HouseView) -> Void) {
      guard house != nil else { return }
      change(&house!.view)
      append(.houseChanged(HouseChanged()), in: nil)
    }

    private func add(_ request: HousePairRequest) -> HousePairAnswer {
      guard let part = house?.codes[request.proof.code ?? ""] else {
        return HousePairAnswer(
          state: .wrongCode,
          words: "That code did not work. Open pairing mode again; a code lasts 15 minutes.")
      }
      houseChanged { view in
        view.parts.append(part)
        view.candidates.removeAll { $0.key == request.candidate }
      }
      return HousePairAnswer(state: .added, words: "Added: \(part.name). No room yet.")
    }

    /// What was signed for a thing until it is taken back.
    private func choose(_ id: PartId, _ fields: JSONObject, _ device: DeviceId) throws {
      guard case .houseChoice(let body) = try owner(fields, [.houseChoice], device),
        body.part == id
      else { throw refusal(.approvalMismatch) }
      houseChanged { view in
        guard let index = view.parts.firstIndex(where: { $0.id == id }) else { return }
        switch body.choice {
        case .always: view.parts[index].choice = .always
        case .ask: view.parts[index].choice = .ask
        case nil:
          (view.parts[index].limits.min, view.parts[index].limits.max) = (body.min, body.max)
        }
      }
    }

    private func change(
      _ route: String, _ words: [String], _ fields: JSONObject, _ device: DeviceId
    ) throws -> Data {
      house?.changes.append((route, fields))
      if words.last == "choice", words.count > 2 {
        try choose(words[2], fields, device)
        return Data("{}".utf8)
      }
      if words.dropFirst().first == "network" {
        try network(words.last == "no", fields, device)
        return Data("{}".utf8)
      }
      let id = words.last?.removingPercentEncoding ?? ""
      if words.last == "scenes" { return try encodedHouse(saveScene(fields)) }
      if words.dropFirst().first == "groups" || words.dropFirst().first == "rooms" {
        arrange(id, fields, isGone: route.hasPrefix("DELETE"))
        return Data("{}".utf8)
      }
      if route.hasPrefix("DELETE") {
        houseChanged { view in
          view.parts.removeAll { $0.device == id || $0.link == id }
          view.bare?.removeAll { $0.id == id }
          view.links.removeAll { $0.id == id }
        }
        return try encodedHouse(HouseRemoveAnswer(removed: [id], answered: true))
      }
      if words.dropFirst().first == "candidates" {
        houseChanged { $0.candidates.removeAll { $0.key == id } }
      }
      if words.dropFirst().first == "parts" { change(part: id, fields) }
      return Data("{}".utf8)
    }

    /// A yes is signed, and counts for the network that the server is in.
    private func network(_ isNo: Bool, _ fields: JSONObject, _ device: DeviceId) throws {
      if isNo, fields["forget"] == .bool(true) {
        guard let mark = house?.view.homeMark, fields["mark"] == .string(mark) else {
          throw refusal(.conflict)
        }
        return houseChanged {
          $0.homeMark = nil
          $0.place = .away
          $0.network = HouseNetwork(mark: mark, link: .wifi, since: $0.asOf, asks: .no)
        }
      }
      guard !isNo else { return houseChanged { $0.network?.asks = .no } }
      guard case .houseNetwork(let body) = try owner(fields, [.houseNetwork], device) else {
        throw refusal(.approvalMismatch)
      }
      let now = house?.view.network
      guard let now, now.mark == body.mark, now.passing == body.passing else {
        throw refusal(.conflict)
      }
      houseChanged { ($0.place, $0.network, $0.homeMark) = (.here, nil, now.mark) }
    }

    private func saveScene(_ fields: JSONObject) throws -> HouseSceneAnswer {
      guard case .string(let name)? = fields["name"] else { throw refusal(.invalidArgument) }
      var home: DeviceId?
      if case .string(let id)? = fields["home"] { home = id }
      let view = house!.view
      guard !view.rooms.contains(where: { $0.home == home && $0.name == name }) else {
        throw refusal(.conflict)
      }
      let there = view.parts.filter { $0.home == home }
      let old = view.groups.first { group in
        group.name == name && group.members.contains { one in there.contains { $0.id == one.part } }
      }
      let lights = there.filter { $0.kind == .light && $0.reach == .ok }
      let group = HouseGroup(
        id: old?.id ?? "grp_\(view.groups.count + 1)", name: name, kind: .scene,
        members: lights.map { part in
          HouseMember(
            part: part.id,
            set: part.state.filter { $0.ability == .power }.map {
              HouseSetting(ability: $0.ability, value: $0.value)
            })
        })
      houseChanged {
        $0.groups.removeAll { $0.id == group.id }
        $0.groups.append(group)
      }
      return HouseSceneAnswer(group: group, words: "Saved: \(name).")
    }

    private func arrange(_ id: String, _ fields: JSONObject, isGone: Bool) {
      houseChanged { view in
        if isGone { view.groups.removeAll { $0.id == id } }
        if let index = view.rooms.firstIndex(where: { $0.id == id }) {
          if case .string(let name)? = fields["name"] { view.rooms[index].name = name }
          if case .integer(let order)? = fields["order"] { view.rooms[index].order = Int(order) }
        }
        guard let index = view.groups.firstIndex(where: { $0.id == id }) else { return }
        if case .string(let name)? = fields["name"] { view.groups[index].name = name }
        guard case .array(let members)? = fields["members"] else { return }
        let left = members.compactMap { member -> PartId? in
          guard case .object(let one) = member, case .string(let part)? = one["part"] else {
            return nil
          }
          return part
        }
        let before = view.groups[index].members
        view.groups[index].members = left.map { part in
          before.first { $0.part == part } ?? HouseMember(part: part)
        }
      }
    }

    private func change(part id: PartId, _ fields: JSONObject) {
      houseChanged { view in
        guard let index = view.parts.firstIndex(where: { $0.id == id }) else { return }
        if case .string(let name)? = fields["name"] { view.parts[index].name = name }
        if case .bool(let alone)? = fields["leaveAlone"] { view.parts[index].leaveAlone = alone }
        if case .string("never")? = fields["choice"] { view.parts[index].choice = .never }
        if case .string("ask")? = fields["choice"] { view.parts[index].choice = .ask }
        if case .object(let limits)? = fields["limits"], case .integer(let min)? = limits["min"],
          case .integer(let max)? = limits["max"]
        {
          (view.parts[index].limits.min, view.parts[index].limits.max) = (Int(min), Int(max))
        }
        if case .string(let room)? = fields["room"] { view.parts[index].room = room }
        if case .string(let name)? = fields["newRoom"] {
          let room = HouseRoom(id: "rm_\(view.rooms.count)", name: name, order: view.rooms.count)
          view.rooms.append(room)
          view.parts[index].room = room.id
        }
      }
    }
  }
#endif
