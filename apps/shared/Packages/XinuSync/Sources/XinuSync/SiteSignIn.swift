import Foundation
import XinuProtocol
import XinuSigning
import XinuStore

/// The way of a login from this device into one page (section 13.12 of the contracts, R-619). Nothing here goes through
/// the store or the outbox: a value is in the bytes of one request, and that request goes once.
extension Workspace {
  /// The Mac opens the page of the site and answers with its card, or with the one that waits already. A browser that
  /// has to start first takes up to 90 seconds, which is longer than one request lasts, so the same one asks again.
  public func openSite(_ account: AccountId) async throws -> SignInAnswer {
    try Self.answer(
      await engine.now(
        Mutation(
          kind: .other, route: "POST /accounts/\(account)/reauth",
          body: ["mode": .string("sign_in")]),
        patience: .seconds(100), waits: true))
  }

  /// The page goes dark and says where the login would go. The answer is told once, so a request whose answer was lost
  /// throws `NoWord`, and another one takes the place of that stage.
  public func beginSignIn(
    at account: AccountId, card: CardId, from: StageRequest.From
  ) async throws -> StageAnswer {
    let stage: StageAnswer = try await once(
      "POST /accounts/\(account)/stage",
      ["card": .string(card), "from": .string(from.rawValue)])
    openSignIn = stage.stageId
    // The app was closed while the page went dark.
    if isClosed || Task.isCancelled {
      await dropSignIn(stage.stageId)
      throw CancellationError()
    }
    return stage
  }

  /// Hands over one field. It is never sent a second time: when no answer came, nobody here knows whether it arrived.
  public func hand(
    _ value: String, as field: String, to stage: StageAnswer, op: UUID = UUID()
  ) async throws -> StageFieldAnswer {
    // A code goes into the page at once, and what was sent is not taken back.
    if field == "code", openSignIn == stage.stageId { openSignIn = nil }
    let answer: StageFieldAnswer = try await once(
      "POST /secrets/stage/\(stage.stageId)/\(field)", ["value": .string(value)], as: op)
    if let result = answer.result { settle(stage, result) }
    return answer
  }

  /// How it went with a code whose answer was lost. The daemon knows the request by its id, so the code does not go
  /// again. Nil: it is still at work. Throws `CodeNeverCame` when the first one did not arrive.
  public func outcome(ofCode op: UUID, in stage: StageAnswer) async throws -> FillAnswer? {
    do {
      let answer: StageFieldAnswer = try await once(
        "POST /secrets/stage/\(stage.stageId)/code", ["value": .string("")], as: op)
      if let result = answer.result { settle(stage, result) }
      return answer.result
    } catch DaemonError.refused(let body) where body.signInReason == "under_way" {
      return nil
    } catch DaemonError.refused(let body) where body.code == .invalidArgument {
      openSignIn = stage.stageId
      throw CodeNeverCame()
    }
  }

  /// Spends the signature: the login goes into the page. The same bytes under the same `op` ask again how it went and
  /// start nothing, so a cut line is no reason to stop asking.
  public func fill(
    _ signed: OwnerSigned, shown stage: StageAnswer, at account: AccountId, as op: UUID
  ) async throws -> FillAnswer {
    guard
      case .owner(.siteFill(let fill))? = try? parseSignedBody(signed.body, expected: [.siteFill]),
      fill.address == stage.address, fill.attempt == stage.attempt, fill.account == account
    else { throw WorkspaceError.askedNoLonger }
    if openSignIn == stage.stageId { openSignIn = nil }
    let data = try await engine.now(
      Mutation(
        kind: .other, route: "POST /accounts/\(account)/fill", body: ["authority": try json(signed)]
      ), as: op, patience: .seconds(60), waits: true)
    let answer: FillAnswer = try Self.answer(data)
    settle(stage, answer)
    return answer
  }

  /// Gives the page back, once. A stage that cannot be told so ends by itself after two minutes.
  public func dropSignIn(_ stage: String) async {
    guard openSignIn == stage else { return }
    openSignIn = nil
    let asking = Task { [engine] in
      _ = try? await engine.now(
        Mutation(kind: .other, route: "DELETE /secrets/stage/\(stage)"), patience: .zero)
    }
    let timer = Task {
      if (try? await Task.sleep(for: .seconds(2))) != nil { asking.cancel() }
    }
    defer { timer.cancel() }
    await asking.value
  }

  /// A page that wants a code still waits for this device.
  private func settle(_ stage: StageAnswer, _ answer: FillAnswer) {
    if answer.next == .code {
      openSignIn = stage.stageId
    } else if openSignIn == stage.stageId {
      openSignIn = nil
    }
  }

  private func once<T: Decodable>(
    _ route: String, _ body: JSONObject, as op: UUID = UUID()
  ) async throws -> T {
    try Self.answer(
      await engine.now(Mutation(kind: .other, route: route, body: body), as: op, patience: .zero))
  }

  private static func answer<T: Decodable>(_ data: Data) throws -> T {
    guard let answer: T = Lenient.decode(try JSONDecoder().decode(JSONValue.self, from: data))
    else { throw DaemonError.unreadable }
    return answer
  }
}

/// The request with the code was lost on its way there. The page still waits for one.
public struct CodeNeverCame: Error {}

extension ErrorBody {
  /// Why a sign-in at a site did not go on.
  public var signInReason: String? {
    guard case .string(let reason)? = details?["reason"] else { return nil }
    return reason
  }
  /// What to offer after it.
  public var signInNext: SignInNext? {
    guard case .string(let next)? = details?["next"] else { return nil }
    return SignInNext(rawValue: next)
  }
}
