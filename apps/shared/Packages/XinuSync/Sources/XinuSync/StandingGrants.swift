import Foundation
import XinuProtocol
import XinuStore

/// The standing permissions, from `GET /policy`.
public struct StandingGrants: Codable, Sendable, Equatable {
  public struct Grant: Codable, Sendable, Equatable, Identifiable {
    public let id: GrantId
    public let state: String
    /// Not said of one for a talk that only another device may see, as `notAfter`.
    public let uses: Int?
    public let notAfter: Millis?
    /// Whether it allows anything at this moment, and if not, why.
    public let counts: Bool
    public let why: String?
    /// What was signed. One that this version cannot read is still shown, and can still be taken back.
    public let body: JSONValue?
    /// In place of `body` for work of a talk that only another device may see.
    public let words: String?
    /// The owner's name for the account or folder that it is about. `body` has only the id.
    public let place: String?

    public init(
      id: GrantId, state: String = "in_force", uses: Int? = 0, notAfter: Millis?,
      counts: Bool = true,
      why: String? = nil, body: JSONValue? = nil, words: String? = nil,
      place: String? = nil
    ) {
      (self.id, self.state, self.uses, self.notAfter) = (id, state, uses, notAfter)
      (self.counts, self.why, self.body) = (counts, why, body)
      (self.words, self.place) = (words, place)
    }

    public var signed: GrantBody? { body.flatMap(Lenient.decode) }

    /// Its time is over or it is used up, so there is nothing left to take back.
    public func hasEnded(at now: Millis) -> Bool {
      if let notAfter, notAfter <= now { return true }
      return why == Self.isOver
    }
    private static let isOver = ErrorCode.approvalExpired.rawValue
  }

  public var grants: [Grant]

  public init(grants: [Grant]) { self.grants = grants }
}

extension Workspace {
  static let takesBack = (before: "POST /grants/", after: "/revoke")

  /// Holds here at once, also without a connection. For the bots it ends when the Mac hears it.
  public func takeBack(_ grant: GrantId) async throws {
    try await outbox.enqueue(
      Mutation(kind: .revoke, route: Self.takesBack.before + grant + Self.takesBack.after))
  }

  /// What the Mac says now, or what it said last when it cannot be reached.
  public func readPermissions() async throws {
    if permissions == nil, let kept = try? await store.permissions() {
      permissions = Lenient.decode(kept)
    }
    guard link.isLive else { return }
    try await keep(load("/policy"))
  }

  private func keep(_ new: StandingGrants) async throws {
    var new = new
    new.grants.removeAll { endedPermissions.contains($0.id) }
    permissions = new
    try await store.keepPermissions(json(new))
  }

  /// What waits to be sent changed. One that waits no longer has reached the Mac, which has ended it.
  func followTakenBack(_ items: [OutboxItem]) async {
    var waiting: [GrantId: OutboxState] = [:]
    for item in items where item.mutation.kind == .revoke {
      let route = item.mutation.route
      waiting[
        String(route.dropFirst(Self.takesBack.before.count).dropLast(Self.takesBack.after.count))] =
        item.state
    }
    let heard = Set(takenBack.keys).subtracting(waiting.keys)
    takenBack = waiting
    guard !heard.isEmpty else { return }
    endedPermissions.formUnion(heard)
    if let permissions { try? await keep(permissions) }
  }
}
