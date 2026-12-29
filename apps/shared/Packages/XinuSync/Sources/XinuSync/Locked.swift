import Foundation
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuStore

/// By what the owner may change their PIN.
public enum PinProof: Sendable, Equatable {
  case face
  case old(String)
  /// For an owner whose face does not work and who has forgotten the PIN.
  case recoveryKey(String)
}

/// The lock, where it meets the daemon and the outbox (R-703). Without one, or with one that is switched off, nothing here
/// does anything.
extension Workspace {
  // MARK: What is known of it

  /// The lock as the Mac has it now. It throws where there is none.
  public func readLock() async throws -> LockAnswer {
    do {
      let said: LockAnswer = try await read("/lock")
      hear(KnownLock(said))
      return said
    } catch DaemonError.refused(let body)
      where [.unsupported, .notFound, .invalidArgument].contains(body.code)
    {
      hear(nil)
      throw DaemonError.refused(body)
    }
  }

  private func hear(_ known: KnownLock?) {
    guard let lock, lock.known != known else { return }
    lock.heard(known)
    try? change { $0.lock = known }
  }

  /// On every connection.
  func lookAtLock() async {
    guard let lock, !isTryOut else { return }
    _ = try? await readLock()
    guard lock.isOn, lock.unknownFaces > 0 else { return }
    lock.toldOfFaces()
    _ = try? await now(Mutation(kind: .other, route: "POST /lock/face-failed"))
  }

  // MARK: Opening

  /// Before the owner's words leave the field. It asks for the face or the finger when the app has closed meanwhile, and
  /// throws only when the owner puts that question away: then the words stay where they are.
  public func ready(for blocks: [MessageBlock]) async throws {
    guard let lock, lock.isOn, !lock.isOpen, !lock.isRefused, !isTryOut, !Self.isStop(blocks)
    else { return }
    if await openLock(reason: "Send this") == .cancelled { throw WorkspaceError.notOpened }
  }

  /// A word that ends something never waits for a face.
  static func isStop(_ blocks: [MessageBlock]) -> Bool {
    guard blocks.count == 1, case .text(let block)? = blocks.first else { return false }
    let words = block.text.lowercased().filter { $0.isLetter || $0.isWhitespace }
    return stopWords.contains(words.split(whereSeparator: \.isWhitespace).joined(separator: " "))
  }

  /// `asks`: false where nobody is in front of the app. Then only a look that is still there can open it.
  @discardableResult
  func openLock(
    reason: String, asks: Bool = true, usesPin: Bool = true
  ) async -> AppLock.Opened {
    guard let lock, lock.isOn, !isTryOut else { return .impossible }
    if lock.isOpen { return .yes }
    lookAtApproving()
    // The owner first has to say that this device is theirs. Until then the daemon takes no opening of it.
    if case .inQuestion = approving { return .impossible }
    var said = AppLock.Opened.impossible
    if canApprove, let epoch = try? await store.link().epoch {
      isAskingOwner = true
      said = await lock.open(
        LockOwner(vault: vault, keys: keys, deviceId: deviceId, epoch: epoch), reason: reason,
        asks: asks)
      isAskingOwner = false
    }
    if said == .notRecognised { Task { await lookAtLock() } }
    if [.impossible, .notRecognised].contains(said), asks, usesPin, link.isLive,
      let known = lock.known, known.hasPin, !known.pinRests
    {
      let isOpen = await lock.askPin { [weak self] in await self?.tryPin($0) ?? .failed }
      said = isOpen ? .yes : .cancelled
    }
    if said == .yes { await lockOpened() }
    return said
  }

  /// "Use your PIN", where the owner has put the question for the face away.
  public func openWithPin() async -> Bool {
    guard let lock, lock.isOn, !lock.isOpen else { return lock?.isOpen == true }
    guard await lock.askPin({ [weak self] in await self?.tryPin($0) ?? .failed }) else {
      return false
    }
    await lockOpened()
    return true
  }

  /// The app came to the front again, or the owner tapped on what waits.
  public func openAgain() async { await openLock(reason: "Open Xinu Bot") }

  func tryPin(_ pin: String) async -> PinTry {
    guard let lock, link.isLive else { return .noLink }
    let key = SessionKey()
    do {
      let answer = try await now(
        Mutation(
          kind: .other, route: AppLock.unlockRoute,
          body: [
            "pin": .string(pin),
            "session": .object(["id": .string(key.id), "pub": .string(key.publicKey)]),
          ]))
      guard let said: UnlockAnswer = Lenient.decode(answer) else { return .failed }
      switch said.state {
      case .open:
        lock.opened(byPin: key)
        return .open
      case .wrongPin: return .wrong(left: said.left)
      case .wait: return .wait(until: said.waitUntil.map(Date.init(millis:)))
      case .rests:
        rests()
        return .rests
      case .unknown: return .failed
      }
    } catch is TransportError { return .noLink } catch is NoWord { return .noLink } catch {
      return .failed
    }
  }

  private func rests() {
    guard var known = lock?.known else { return }
    known.pinRests = true
    hear(known)
  }

  /// The daemon hears of the opening before anything that was ordered in it, and what waited for the owner goes now.
  func lockOpened() async {
    await keepOpening()
    guard let prove = lock?.prover else { return }
    let cutoff = now().addingTimeInterval(-AppLock.openingCounts).millis
    try? await store.ownerIsHere(renewingBefore: cutoff) { item in
      if item.mutation.kind == .answer, let card = item.mutation.cardId,
        let answer = item.mutation.body["answer"]
      {
        return try prove(item.id, card, answer)
      }
      guard let thread = item.mutation.threadId, let words = item.mutation.body["blocks"] else {
        return nil
      }
      return try prove(item.id, thread, words)
    }
    Task { await engine.flush() }
  }

  private func keepOpening() async {
    guard let opening = lock?.takeOpening() else { return }
    // Where it cannot be kept the daemon does not know the session, and the app is asked for another.
    try? await store.enqueue(opening, id: UUID(), at: now().millis)
    Task { await engine.flush() }
  }

  // MARK: What is ordered

  /// The owner has shown themselves with a face or a finger and the app is still open. A PIN signs nothing.
  public var signsOrdered: Bool {
    guard let lock, lock.isOpen, lock.look != nil else { return false }
    return canApprove && !isTryOut && link.isLive
  }

  /// What a message carries beside its words. Nothing without a lock, so it is the same message as ever.
  func proof(
    of op: UUID, in thread: ThreadId, _ words: JSONValue, by way: RequestWay
  ) async -> JSONObject {
    guard let lock, lock.isOn, !isTryOut else { return [:] }
    if way == .watch { return ["way": .string(way.rawValue)] }
    lock.touched()
    if let prove = lock.prover,
      let field = try? prove(op.uuidString.lowercased(), thread, words)
    {
      await keepOpening()
      return ["session": field]
    }
    return way == .app ? [:] : ["way": .string(way.rawValue)]
  }

  func heard(_ word: LockWord) async {
    guard let lock else { return }
    switch word {
    case .wantsTheOwner(let session):
      lock.forget(session: session)
      // It may be news to this app that there is a lock, or that there is none any more.
      if !lock.isOn { _ = try? await readLock() }
      guard lock.isOn, !lock.isRefused else {
        try? await store.ownerIsHere()
        return await engine.flush()
      }
      // The PIN is only asked for where the owner taps: over another sheet the question would not be seen.
      let isOpen =
        await openLock(reason: "Send what you wrote", asks: isAttended, usesPin: false) == .yes
      // It may have been open all the while, under another session than the one of the message.
      if isOpen { await lockOpened() }
    case .refused(let session, let hasNoLock):
      lock.refused(session: session)
      if hasNoLock { _ = try? await readLock() }
    }
  }

  /// The owner does not want to open the app for it. The bot gets the words, and asks before it does anything with weight.
  public func sendUnproved(_ id: String) async throws {
    try await store.ownerIsHere(only: id)
    Task { await engine.flush() }
  }

  // MARK: What waited, and who tried

  public func closedRequests() async throws -> [ClosedRequest] {
    let answer: ClosedRequests = try await read("/lock/requests")
    return answer.requests
  }

  public func attempts() async throws -> [Attempt] {
    let answer: AttemptsAnswer = try await read("/lock/attempts")
    return answer.attempts
  }

  public func block(_ attempt: Attempt, _ isBlocked: Bool) async throws {
    try await now(
      Mutation(
        kind: .other, route: "POST /lock/attempts/\(attempt.id)/block",
        body: ["blocked": .bool(isBlocked)]))
  }

  /// "Not me" needs no proof: it only takes something away.
  public func deny(_ request: ClosedRequest) async throws {
    try await now(
      Mutation(
        kind: .other, route: "POST /lock/requests/\(request.id)", body: ["isMine": .bool(false)]))
  }

  /// "It was me", over the very words that the owner read. Gives the talk in which it goes on.
  public func claim(_ request: ClosedRequest) async throws -> ThreadId {
    do { return try await claimOnce(request) } catch DaemonError.refused(let body)
      where body.isAppClosed || body.code == .badSignature
    {
      lock?.forget(session: nil)
      return try await claimOnce(request)
    }
  }

  private func claimOnce(_ request: ClosedRequest) async throws -> ThreadId {
    switch await openLock(reason: "Say that this was you") {
    case .yes: break
    case .cancelled: throw WorkspaceError.notOpened
    case .impossible, .notRecognised: throw WorkspaceError.cannotApprove
    }
    let op = UUID()
    guard await openingArrived(),
      let field = try lock?.prover?(
        op.uuidString.lowercased(), request.id, .string(request.asks))
    else { throw TransportError.hostSilent }
    let answer = try await engine.now(
      Mutation(
        kind: .other, route: "POST /lock/requests/\(request.id)",
        body: ["isMine": .bool(true), "session": field]), as: op)
    return try JSONDecoder().decode(ClosedAnswer.self, from: answer).threadId
  }

  /// The outbox takes the opening to the Mac, and this waits until it has.
  private func openingArrived() async -> Bool {
    let spent = clock.stopwatch()
    while let session = lock?.session, spent() < SyncEngine.tapPatience {
      guard let waiting = try? await store.outbox() else { return false }
      if !waiting.contains(where: { $0.opens == session }) { return true }
      await engine.flush()
      try? await Task.sleep(for: .milliseconds(50))
    }
    return false
  }

  // MARK: Its settings

  /// Always with a new look at the face.
  @discardableResult
  public func setLock(
    isOn: Bool, idleMinutes: Int, pausesStanding: Bool, reason: String
  ) async throws -> LockAnswer {
    let signed = try await sign(
      .lock(
        OwnerLock(
          expiresAt: 0, epoch: 0, deviceId: "", nonce: "", isOn: isOn, idleMinutes: idleMinutes,
          pausesStanding: pausesStanding)), reason: reason)
    try await now(
      Mutation(kind: .other, route: "POST /lock/settings", body: ["authority": try json(signed)]))
    return try await readLock()
  }

  /// Without `pin` there is none from now on.
  public func setPin(_ pin: String?, by proof: PinProof, reason: String) async throws -> PinAnswer {
    var body: JSONObject = [:]
    switch proof {
    case .face:
      let purpose = OwnerPin.Purpose(rawValue: pin == nil ? "off" : "set") ?? .off
      body["owner"] = try json(
        await sign(
          .pin(OwnerPin(expiresAt: 0, epoch: 0, deviceId: "", nonce: "", purpose: purpose)),
          reason: reason))
    case .old(let old): body["old"] = .string(old)
    case .recoveryKey(let key): body["recoveryKey"] = .string(key)
    }
    if let pin { body["pin"] = .string(pin) }
    let answer = try await now(Mutation(kind: .other, route: "POST /lock/pin", body: body))
    guard let said: PinAnswer = Lenient.decode(answer) else { throw DaemonError.unreadable }
    if said.state == .rests { rests() } else { _ = try? await readLock() }
    return said
  }
}

extension OwnerBody {
  /// What changes who may open or sign, takes data out or away for good, or shows a secret: the owner looks anew for each.
  /// Everything else is signed with the look that opened the app, as long as that lasts.
  var needsNewLook: Bool {
    switch self {
    case .unlock, .lock, .pin, .device, .vaultSetup, .vaultChoice, .vaultDevice, .vaultRekey,
      .vaultShow, .export, .purge, .rollback, .hostedNotice, .retire, .codeSource:
      true
    case .policy, .limit, .proposal, .automation, .resume, .folder, .resolve, .release, .mandate,
      .houseRemove, .houseNoHeat, .houseAct, .houseChoice, .houseCamera, .houseCameraSound,
      .linkRelay, .siteFill, .takeover, .restart, .call:
      false
    }
  }
}
