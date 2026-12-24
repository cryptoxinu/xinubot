import XinuProtocol

// The frame `house.now` as L92a sends it. The types of the contract take the place of these when its branch is joined.

/// What parts are now, whole. `again`: more than values is another; the client reads `GET /house`.
public struct HouseNow: Codable, Sendable, Equatable {
  public var parts: [HousePartNow]
  public var line: String
  public var on: Int
  public var again: Bool?

  public init(parts: [HousePartNow], line: String, on: Int, again: Bool? = nil) {
    self.parts = parts
    self.line = line
    self.on = on
    self.again = again
  }
}

public struct HousePartNow: Codable, Sendable, Equatable {
  public var id: PartId
  public var reach: HouseReach
  public var since: Millis
  public var state: [HouseState]

  public init(id: PartId, reach: HouseReach, since: Millis, state: [HouseState]) {
    self.id = id
    self.reach = reach
    self.since = since
    self.state = state
  }
}
