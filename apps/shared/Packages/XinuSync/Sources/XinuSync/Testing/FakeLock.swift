#if DEBUG
  import Foundation
  import XinuProtocol
  import XinuSigning
  import XinuVerify

  /// The lock as `daemon/src/unlock` has it. Nil in `FakeDaemon.lock`: that daemon has none, as an older one.
  public struct FakeLock: Sendable {
    public var rev = 0
    public var isOn = true
    public var idleMinutes = 15
    public var pausesStanding = false
    public var pin: String?
    /// Wrong ones in a row, by device.
    public var wrongPins: [DeviceId: Int] = [:]
    public var waitUntil: Millis?
    public var recoveryKey = "right key"
    /// The public halves of the sessions, each with the device that opened it.
    public var sessions: [String: (pub: String, device: DeviceId)] = [:]
    public var hasOpened: Set<DeviceId> = []
    public var requests: [ClosedRequest] = []
    public var attempts: [Attempt] = []
    /// What a message proved, by its `clientOpId`: `session:<id>`, `closed:<way>` or nothing.
    public var proofs: [String: String] = [:]
    public var claimed: [String] = []
    public var denied: [String] = []
    /// So many messages to `POST /lock/face-failed`.
    public var unknownFaces = 0
    /// So many openings came.
    public var openings = 0
    /// Every opening is answered so.
    public var refusesOpenings: ErrorBody?

    public init() {}

    static let mostWrong = 10
    static let day: Millis = 24 * 60 * 60_000
  }

  extension FakeDaemon {
    static let appClosed: JSONObject = ["reason": .string("app_closed")]

    /// Nothing without a lock. Throws where the app has to ask for the face, before anything is stored.
    func prove(
      _ request: MessageRequest, in thread: ThreadId, _ device: DeviceId, _ op: String
    ) throws {
      guard lock?.isOn == true else { return }
      guard let proof = request.session else {
        if lock?.hasOpened.contains(device) == true {
          lock?.proofs[op] = "closed:\(request.way?.rawValue ?? "app")"
        }
        return
      }
      try check(proof, op: op, thread: thread, words: try value(request.blocks), device)
      lock?.proofs[op] = "session:\(proof.id)"
    }

    func check(
      _ proof: SessionProof, op: String, thread: String, words: JSONValue, _ device: DeviceId
    ) throws {
      guard let session = lock?.sessions[proof.id], session.device == device else {
        throw refusal(.needsApproval, Self.appClosed)
      }
      let text = try canonicalJson(
        .object([
          "v": .integer(1), "kind": .string("order"), "at": .integer(Int64(proof.at)),
          "op": .string(op), "session": .string(proof.id), "thread": .string(thread),
          "words": .string(sha256Hex(try canonicalJson(words))),
        ]))
      guard verifySignature(text, proof.signature, session.pub) else {
        throw refusal(.badSignature)
      }
      guard now().millis - proof.at <= FakeLock.day else {
        throw refusal(.needsApproval, Self.appClosed)
      }
    }

    func readLock(_ words: [String], _ device: DeviceId) throws -> Data {
      guard let lock else { throw refusal(.unsupported) }
      switch words.dropFirst().first {
      case nil:
        return try json(
          LockAnswer(
            rev: lock.rev, isOn: lock.isOn, idleMinutes: lock.idleMinutes,
            pausesStanding: lock.pausesStanding,
            hasPin: lock.pin != nil,
            pinRests: lock.wrongPins[device, default: 0] >= FakeLock.mostWrong,
            waitUntil: lock.waitUntil, harmless: Self.harmless, goesOn: Self.goesOn))
      case "requests": return try json(ClosedRequests(requests: lock.requests))
      case "attempts": return try json(AttemptsAnswer(attempts: lock.attempts))
      default: throw refusal(.notFound)
      }
    }

    /// As `daemon/src/unlock/settings.ts` says it.
    static let harmless = [
      "Reading and answering on your own paired phone or Mac: “what is on today”, “what did Anna write”.",
      "Notes, lists and drafts that a bot keeps for you and shows to nobody else.",
      "Stopping something: “stop”, “pause everything”, “that was not me”.",
    ]
    static let goesOn = [
      "Routines and standing permissions that you signed before.", "Reminders and alarms.",
      "Rules of your home.", "A job that you ordered while the app was open goes on to its end.",
      "If you pause routines, scheduled work stops while Xinu Bot is closed on all your devices. Reminders and alarms still ring.",
    ]

    func changeLock(
      _ words: [String], _ fields: JSONObject, _ body: Data, _ device: DeviceId, _ op: String
    ) throws -> Data {
      guard lock != nil else { throw refusal(.unsupported) }
      switch words.dropFirst().first {
      case "unlock": return try json(unlock(read(UnlockRequest.self, body), fields, device))
      case "settings":
        guard case .lock(let new) = try owner(fields, [.lock], device) else {
          throw refusal(.approvalMismatch)
        }
        if let lock, new.rev != lock.rev {
          throw refusal(
            .conflict,
            [
              "rev": .integer(Int64(lock.rev)), "isOn": .bool(lock.isOn),
              "idleMinutes": .integer(Int64(lock.idleMinutes)),
              "pausesStanding": .bool(lock.pausesStanding),
            ])
        }
        lock?.rev += 1
        lock?.isOn = new.isOn
        lock?.idleMinutes = new.idleMinutes
        lock?.pausesStanding = new.pausesStanding
        if !new.isOn { lock?.sessions = [:] }
      case "pin": return try json(changePin(read(PinRequest.self, body), fields, device))
      case "face-failed": lock?.unknownFaces += 1
      case "requests" where words.count == 3:
        return try json(answer(words[2], read(ClosedAnswerRequest.self, body), device, op))
      case "attempts" where words.count == 4:
        guard let at = lock?.attempts.firstIndex(where: { $0.id == words[2] }) else {
          throw refusal(.notFound)
        }
        let next = lock?.attempts[at].next ?? []
        switch words[3] {
        case "known":
          let known = try read(KnownRequest.self, body).known
          lock?.attempts[at].next = next.map {
            $0 == .iKnowThem || $0 == .iDoNotKnowThem ? (known ? .iDoNotKnowThem : .iKnowThem) : $0
          }
        case "block":
          let blocked = try read(BlockRequest.self, body).blocked
          lock?.attempts[at].next = next.map {
            $0 == .block && blocked ? .unblock : $0 == .unblock && !blocked ? .block : $0
          }
        default: throw refusal(.notFound)
        }
      default: throw refusal(.notFound)
      }
      return try json(JSONObject())
    }

    private func unlock(
      _ request: UnlockRequest, _ fields: JSONObject, _ device: DeviceId
    ) throws -> UnlockAnswer {
      if let body = lock?.refusesOpenings { throw Refusal(body: body) }
      guard lock?.isOn == true else {
        throw refusal(.unsupported, ["reason": .string("lock_off")])
      }
      var session = request.session
      if request.opened != nil {
        let signed = try owner(["authority": fields["opened"] ?? .null], [.unlock], device)
        guard case .unlock(let said) = signed else { throw refusal(.approvalMismatch) }
        session = OpenedSession(id: said.sessionId, pub: said.sessionPub)
      } else {
        guard let pin = request.pin, lock?.pin != nil else { throw refusal(.needsApproval) }
        if let wrong = tried(pin, device) {
          return UnlockAnswer(state: wrong.state, waitUntil: wrong.until, left: wrong.left)
        }
      }
      guard let session else { throw refusal(.invalidArgument) }
      guard lock?.sessions[session.id] == nil else { throw refusal(.conflict) }
      lock?.sessions[session.id] = (session.pub, device)
      lock?.hasOpened.insert(device)
      lock?.wrongPins[device] = 0
      lock?.openings += 1
      return UnlockAnswer(state: .open, sessionId: session.id, idleMinutes: lock?.idleMinutes)
    }

    private func tried(
      _ pin: String?, _ device: DeviceId
    ) -> (state: UnlockAnswer.State, until: Millis?, left: Int?)? {
      let before = lock?.wrongPins[device, default: 0] ?? 0
      if before >= FakeLock.mostWrong { return (.rests, nil, nil) }
      if let until = lock?.waitUntil, until > now().millis { return (.wait, until, nil) }
      guard pin != lock?.pin else {
        lock?.wrongPins[device] = 0
        return nil
      }
      lock?.wrongPins[device] = before + 1
      let left = FakeLock.mostWrong - before - 1
      return left == 0 ? (.rests, nil, nil) : (.wrongPin, nil, left)
    }

    private func changePin(
      _ request: PinRequest, _ fields: JSONObject, _ device: DeviceId
    ) throws -> PinAnswer {
      if let new = request.pin {
        guard new.count >= 6 else {
          throw Refusal(.invalidArgument, "a PIN has at least 6 digits")
        }
        guard Set(new).count > 1 else {
          throw Refusal(.invalidArgument, "this PIN is easy to guess, take another one")
        }
      }
      if request.owner != nil {
        let signed = try owner(["authority": fields["owner"] ?? .null], [.pin], device)
        guard case .pin(let said) = signed, (said.purpose == .set) == (request.pin != nil) else {
          throw refusal(.approvalMismatch)
        }
      } else if let key = request.recoveryKey {
        guard key == lock?.recoveryKey else {
          throw Refusal(.invalidArgument, "this is not the recovery key of this Xinu Bot")
        }
      } else {
        guard lock?.pin != nil else { throw refusal(.needsApproval) }
        if let wrong = tried(request.old, device) {
          return PinAnswer(
            state: .init(rawValue: wrong.state.rawValue), waitUntil: wrong.until, left: wrong.left)
        }
      }
      lock?.pin = request.pin
      lock?.wrongPins = [:]
      return PinAnswer(state: request.pin == nil ? .off : .set)
    }

    private func answer(
      _ id: String, _ request: ClosedAnswerRequest, _ device: DeviceId, _ op: String
    ) throws -> ClosedAnswer {
      guard let asked = lock?.requests.first(where: { $0.id == id }) else {
        throw refusal(.conflict)
      }
      if request.isMine {
        guard let proof = request.session else { throw refusal(.needsApproval, Self.appClosed) }
        try check(proof, op: op, thread: id, words: .string(asked.asks), device)
        lock?.claimed.append(id)
      } else {
        lock?.denied.append(id)
      }
      lock?.requests.removeAll { $0.id == id }
      return ClosedAnswer(threadId: asked.threadId)
    }
  }
#endif
