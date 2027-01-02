import Foundation
import XinuProtocol
import XinuSigning
import XinuStore

/// A bot that the owner wants. The Mac writes its folder, and it is there when the owner has signed that.
public struct BotWish: Sendable, Equatable {
  public var name: String
  /// In the owner's words. Only with a starter it can be empty.
  public var job: String
  public var starter: Slug?
  public var look: NewBotLook
  public var spaces: [Slug]
  public var agent: AgentWish

  public init(
    name: String, job: String = "", starter: Slug? = nil, look: NewBotLook, spaces: [Slug],
    agent: AgentWish = AgentWish()
  ) {
    (self.name, self.job, self.starter) = (name, job, starter)
    (self.look, self.spaces, self.agent) = (look, spaces, agent)
  }
}

extension Workspace {
  /// The first upload is temporary. Only the copy the helper drew can belong to a bot.
  public func prepareBotPicture(jpeg: Data) async throws -> BlobAnswer {
    guard jpeg.count <= Self.largestFile else { throw WorkspaceError.tooLarge }
    let data = try await engine.provenForFiles().send("POST", "/blobs", jpeg, type: "image/jpeg")
    let upload = try JSONDecoder().decode(BlobAnswer.self, from: data)
    guard upload.size == jpeg.count, upload.sha256 == sha256Hex(jpeg) else {
      throw WorkspaceError.wrongBytes
    }
    try Task.checkCancellation()
    return try await now(
      Mutation(kind: .other, route: "POST /bot-pictures", body: ["blob": .string(upload.sha256)]),
      reading: BlobAnswer.self)
  }

  /// Check the name before using it as a path, and check even a cached copy before showing it for signing.
  @concurrent nonisolated public func botPicture(_ digest: Sha256) async throws -> Data {
    guard digest.wholeMatch(of: /[a-f0-9]{64}/) != nil else { throw DaemonError.unreadable }
    return try await verifiedUnaskedBlob(digest)
  }

  public func ask(for wish: BotWish) async throws -> NewBotAnswer {
    var body: JSONObject = [
      "name": .string(wish.name), "look": try json(wish.look),
      "spaces": .array(wish.spaces.map(JSONValue.string)),
    ]
    if !wish.job.isEmpty { body["job"] = .string(wish.job) }
    if let starter = wish.starter { body["starter"] = .string(starter) }
    if let only = wish.agent.only {
      body["only"] = try json(only)
      if wish.agent.elsewhere { body["elsewhere"] = .bool(true) }
    }
    if wish.agent.efficient { body["efficient"] = .bool(true) }
    return try await now(
      Mutation(kind: .other, route: "POST /bots", body: body), reading: NewBotAnswer.self)
  }

  /// A suggestion that waits, with the text that a signature is for.
  public func suggestion(_ id: ProposalId) async throws -> ProposalRecord? {
    var after: String?
    repeat {
      let page: ProposalsPage = try await load(
        "/proposals?state=open" + (after.map { "&after=\($0)" } ?? ""))
      if let found = page.proposals.first(where: { $0.id == id }) { return found }
      after = page.next
    } while after != nil
    return nil
  }
}

extension ProposalRecord {
  /// What the owner signs to accept it. Who signs, and when, is filled in at that moment.
  public var yes: OwnerBody {
    .proposal(
      OwnerProposal(
        expiresAt: 0, epoch: 0, deviceId: "", nonce: "", proposalId: id,
        diffDigest: sha256Hex(diff), confirmReplace: contradicts != nil))
  }
}
