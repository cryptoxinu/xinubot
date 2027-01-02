#if DEBUG
  import Foundation
  import XinuProtocol
  import XinuSigning
  import XinuVerify

  /// A computer of the fake daemon. It answers as `daemon/src/computers` does: who holds it, under which number, and
  /// what of the owner's input was carried out.
  public struct FakeComputer: Sendable {
    public var info: ComputerInfo
    public var picture: Data
    public var size: (width: Int, height: Int)
    public var origin: String?
    public var step: String?
    public var next: String?
    public var also: [ComputerTab] = []
    public var challenge: ComputerChallenge?
    public var steps: [(step: ComputerStep, picture: Data)] = []
    public var cursor: ComputerCursor?
    public var isSensitive = false
    public var isSecret = false
    /// What still stands there when the owner gives it back.
    public var left: [LookReason] = []
    /// So many batches are carried out without a word, as when the line goes before the answer.
    public var silentBatches = 0
    /// Control ends before the reconnecting viewer receives its input answer.
    public var endOnResume = false
    /// What the owner did there, each once and in order.
    public fileprivate(set) var done: [InputEvent] = []
    /// What the owner wrote for the bot, for each time they gave it back.
    public fileprivate(set) var notes: [String?] = []
    public fileprivate(set) var heard: [ComputerAsk] = []
    public fileprivate(set) var isPaused = false
    fileprivate var take: (id: String, hash: Sha256?)?
    fileprivate var applied = 0
    fileprivate var frame = 0

    public init(_ info: ComputerInfo, picture: Data, size: (width: Int, height: Int)) {
      self.info = info
      self.picture = picture
      self.size = size
    }
  }

  /// A device in front of one.
  struct FakeViewer {
    let computer: ComputerId
    let device: DeviceId
    let socket: FakeSocket
    let fresh: String
    var isLooking = false
  }

  extension FakeDaemon {
    func answerComputers(_ method: String, _ words: [String]) throws -> Data {
      if method == "GET" { return try json(ComputersAnswer(computers: computers.map(\.info))) }
      guard words.count == 3, let place = computers.firstIndex(where: { $0.info.id == words[1] })
      else { throw refusal(.notFound) }
      change(place) {
        $0.info.state = words[2] == "start" ? .awake : .asleep
        $0.info.reason = nil
      }
      return Data("{}".utf8)
    }

    /// As when a bot begins something there, or the page changes.
    public func change(_ place: Int, _ work: @Sendable (inout FakeComputer) -> Void) {
      work(&computers[place])
      let info = computers[place].info
      append(
        .computerChanged(
          ComputerChanged(
            id: info.id, state: info.state, holder: info.control.holder, gen: info.control.gen)),
        in: nil)
      for id in viewers.keys where viewers[id]?.computer == info.id { tellAll(id) }
    }

    /// The way to those who look is gone, and nothing else is.
    public func cutViewers() {
      for viewer in viewers.values { viewer.socket.end(TransportError.hostSilent) }
      viewers = [:]
    }

    /// The signed hello first, as on the stream. Until then it says nothing of the computer.
    func heard(
      _ socket: FakeSocket, _ text: String, at computer: ComputerId, _ challenge: String,
      _ pub: String
    ) {
      if viewers[socket.id] != nil { return heard(socket.id, text) }
      guard let hello = try? read(StreamHello.self, Data(text.utf8)),
        isSigned(hello, challenge, pub)
      else { return socket.end(TransportError.closed(4401)) }
      guard let one = computers.first(where: { $0.info.id == computer }) else {
        return socket.end(TransportError.closed(4404))
      }
      let viewer = FakeViewer(
        computer: computer, device: socket.device, socket: socket, fresh: Wire.nonce())
      viewers[socket.id] = viewer
      tell(
        socket.id,
        .hello(ComputerHello(info: one.info, viewers: viewers.count, fresh: viewer.fresh)))
      tellAll(socket.id)
    }

    private func tell(_ id: UUID, _ word: ComputerTell) {
      guard let data = try? json(word) else { return }
      viewers[id]?.socket.push(String(decoding: data, as: UTF8.self))
    }

    private func tellAll(_ id: UUID) {
      guard let viewer = viewers[id],
        let one = computers.first(where: { $0.info.id == viewer.computer })
      else { return }
      let owns = one.take != nil && one.info.control.deviceId == viewer.device
      var state = one.info.control
      state.takeId = owns ? one.take?.id : nil
      tell(
        id,
        .control(
          ComputerControl(
            control: state, challenge: one.challenge, also: one.also.isEmpty ? nil : one.also)))
      let isShown = one.info.state == .awake && (one.take == nil || owns)
      tell(
        id,
        .status(
          ComputerStatus(
            state: one.info.state, reason: one.info.reason,
            startsWithinMs: one.info.startsWithinMs, work: one.info.work,
            paused: one.isPaused ? true : nil, step: one.take == nil ? one.step : nil,
            next: one.take == nil ? one.next : nil)))
      if viewer.isLooking, isShown { show(id) }
    }

    private func show(_ id: UUID) {
      guard let place = computers.firstIndex(where: { $0.info.id == viewers[id]?.computer }) else {
        return
      }
      computers[place].frame += 1
      let one = computers[place]
      tell(
        id,
        .frame(
          ComputerFrame(
            meta: FrameMeta(
              n: one.frame, t: now().millis, gen: one.info.control.gen, width: one.size.width,
              height: one.size.height, key: true, origin: one.origin, sensitive: one.isSensitive,
              secureFocus: one.isSecret, cursor: one.cursor), bytes: one.picture.count)))
      viewers[id]?.socket.push(one.picture)
    }

    private func heard(_ id: UUID, _ text: String) {
      guard let viewer = viewers[id],
        let place = computers.firstIndex(where: { $0.info.id == viewer.computer }),
        let ask = try? read(ComputerAsk.self, Data(text.utf8))
      else { return }
      computers[place].heard.append(ask)
      do { try act(ask, id, viewer, place) } catch let refusal as Refusal {
        tell(
          id,
          .refused(
            ComputerRefused(
              what: Self.name(ask), code: refusal.body.code, message: refusal.body.message)))
      } catch { viewer.socket.end(error) }
    }

    private static func name(_ ask: ComputerAsk) -> String {
      switch ask {
      case .take: "take"
      case .solve: "solve"
      case .resume: "resume"
      case .handBack: "hand_back"
      case .input: "input"
      default: "other"
      }
    }

    private func act(_ ask: ComputerAsk, _ id: UUID, _ viewer: FakeViewer, _ place: Int) throws {
      let one = computers[place]
      switch ask {
      case .beat: tell(id, .beat(ComputerBeat()))
      case .want:
        viewers[id]?.isLooking = true
        tellAll(id)
      case .take(let take):
        let signed = try owner(["authority": value(take.owner)], [.takeover], viewer.device)
        guard case .takeover(let body) = signed,
          body.computer == viewer.computer, body.gen == one.info.control.gen
        else { throw refusal(.approvalMismatch) }
        // A scene can start with another device in control, before any viewer connects.
        let control = one.info.control
        if control.holder == .owner, control.deviceId != viewer.device, !body.force {
          throw refusal(.ownerInControl)
        }
        hold(place, body.takeId, body.resumeHash, body.scope == .full ? .full : .challenge, viewer)
      case .solve(let solve):
        hold(
          place, UUID().uuidString.lowercased(), nil, solve.scope == .public ? .public : .challenge,
          viewer)
      case .resume(let resume):
        guard let take = one.take, take.id == resume.takeId, let hash = take.hash,
          let proof = try? resumeProof(
            Self.bytes(hash), computer: viewer.computer, takeId: take.id,
            gen: one.info.control.gen, fresh: viewer.fresh), proof == resume.proof
        else { throw refusal(.staleControl) }
        if one.endOnResume { return release(place, waits: true) }
        change(place) { $0.info.control.gen += 1 }
        answer(id, take.id, one.applied, [])
      case .input(let input): try carryOut(input.batch, id, place)
      case .background:
        viewers[id]?.isLooking = false
        if one.take != nil { release(place, waits: true) }
      case .handBack(let word):
        if !one.left.isEmpty, word.see != true, word.close != true {
          var state = one.info.control
          state.takeId = one.take?.id
          let check = LookCheck(ok: false, why: one.left)
          return tell(id, .control(ComputerControl(control: state, check: check)))
        }
        computers[place].notes.append(word.line)
        release(place, waits: false)
      case .pause: change(place) { $0.isPaused = true }
      case .resumeRun: change(place) { $0.isPaused = false }
      case .stop:
        change(place) { ($0.info.work, $0.step, $0.next) = (nil, nil, nil) }
        release(place, waits: false)
      case .stepsGet:
        tell(id, .steps(ComputerSteps(steps: one.steps.map(\.step))))
        for (step, picture) in one.steps {
          tell(id, .step(ComputerStepPicture(n: step.n, bytes: picture.count)))
          viewer.socket.push(picture)
        }
      case .seen, .recordStop, .unknown: break
      }
    }

    private func hold(
      _ place: Int, _ take: String, _ hash: Sha256?, _ scope: ControlScope, _ viewer: FakeViewer
    ) {
      let at = now().millis
      change(place) {
        ($0.take, $0.applied) = ((take, hash), 0)
        $0.info.control = ControlState(
          holder: .owner, gen: $0.info.control.gen + 1, since: at, deviceId: viewer.device,
          takeId: nil, scope: scope)
      }
    }

    private func release(_ place: Int, waits: Bool) {
      let at = now().millis
      change(place) {
        $0.take = nil
        let holder: ComputerHolder = waits || $0.info.work == nil ? .none : .agent
        $0.info.control = ControlState(
          holder: holder, gen: $0.info.control.gen + 1, since: at, waits: waits ? true : nil)
      }
    }

    private func carryOut(_ batch: InputBatch, _ id: UUID, _ place: Int) throws {
      let one = computers[place]
      guard one.take?.id == batch.takeId, batch.gen == one.info.control.gen else {
        throw refusal(.staleControl)
      }
      if batch.seq == one.applied + 1 {
        computers[place].done += batch.events
        computers[place].applied = batch.seq
      }
      guard one.silentBatches == 0 else {
        computers[place].silentBatches -= 1
        return
      }
      answer(id, batch.takeId, computers[place].applied, [])
    }

    private func answer(_ id: UUID, _ take: String, _ applied: Int, _ refused: [Int]) {
      let said = InputAnswer(applied: applied, refused: refused)
      tell(id, .inputAnswer(ComputerInputAnswer(takeId: take, answer: said)))
    }

    private static func bytes(_ hash: Sha256) -> Data {
      let digits = Array(hash.utf8)
      return Data(
        stride(from: 0, to: digits.count, by: 2).compactMap {
          UInt8(String(decoding: digits[$0..<$0 + 2], as: UTF8.self), radix: 16)
        })
    }
  }
#endif
