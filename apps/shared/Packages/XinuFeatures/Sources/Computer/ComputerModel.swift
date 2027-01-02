import Foundation
import Observation
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// One computer of a bot in front of the owner: its picture, who has it, and what they do there. Everything is in
/// memory and goes with the page (rule 15 of L54).
@MainActor @Observable
final class ComputerModel {
  enum Line: Equatable {
    case opening, open
    /// It is tried again by itself.
    case lost
    /// The computer is not there any more.
    case gone
    /// Three devices look at it already.
    case full
  }

  struct Picture {
    let meta: FrameMeta
    let image: Image
    /// As it came, for a still that the owner sends.
    let data: Data
  }

  struct Step: Identifiable {
    let id: Int
    let at: Millis
    let label: String
    var image: Image?
  }

  let id: ComputerId
  /// The tab that is asked for. Nil: the one in which the bot is at work.
  private(set) var at: LeaseId?
  private(set) var line = Line.opening
  private(set) var info: ComputerInfo?
  private(set) var status: ComputerStatus?
  private(set) var control: ComputerControl?
  private(set) var picture: Picture?
  private(set) var isStills = false
  /// What the bot did last, as far as this page saw it.
  private(set) var done: [String] = []
  private(set) var steps: [Step] = []
  /// What of the owner's is still there, which holds the way back until they have said what becomes of it.
  private(set) var check: LookCheck?
  private(set) var isSigning = false
  private(set) var isGivingBack = false
  private(set) var isWaking = false
  /// The last thing that the owner did there was not taken, as on a page that is closed for them too.
  private(set) var wasRefused = false
  var note = ""
  var problem: String?

  @ObservationIgnored let host: any ComputerHost
  @ObservationIgnored private let clock: any Clock<Duration>
  @ObservationIgnored private let decode: @Sendable (Data, Int) async -> Image?
  @ObservationIgnored private var work: Task<Void, Never>?
  /// Counts how often the page was opened, so that nothing of an earlier time reaches this one.
  @ObservationIgnored private var visit = 0
  @ObservationIgnored private var asks: AsyncStream<ComputerAsk>.Continuation?
  @ObservationIgnored private var wire: (any ComputerWire)?
  @ObservationIgnored private var unheard = 0
  @ObservationIgnored private var fresh = ""
  /// The take of this device, and the one that was signed and has no answer yet. Observed: the page shows whose it is.
  private var take: Take?
  @ObservationIgnored private var asked: Take?
  @ObservationIgnored private var isSolving = false
  @ObservationIgnored private var mustResume = false
  @ObservationIgnored private var queue = InputQueue()
  @ObservationIgnored private var back: ComputerHandBack?
  @ObservationIgnored private var isLooking = false
  @ObservationIgnored private var isInFront = true
  @ObservationIgnored private var refusedBefore: Set<Int> = []
  /// The Mac has yet to say what of the last take arrived.
  @ObservationIgnored private var isResuming = false
  /// One picture now and then, for a row of the list.
  @ObservationIgnored private let isSmall: Bool

  private struct Take: Equatable {
    let id: String
    /// Nil where nothing was signed. Such a take ends with its line.
    let secret: TakeSecret?
    static func == (one: Take, other: Take) -> Bool { one.id == other.id }
  }

  static let beat: Duration = .seconds(5)
  private static let waits: [Duration] = [.seconds(1), .seconds(2), .seconds(4), .seconds(5)]
  /// How long the last words may take when the page closes.
  private static let farewell: Duration = .seconds(2)

  init(
    _ id: ComputerId, at: LeaseId? = nil, isSmall: Bool = false, host: any ComputerHost,
    clock: any Clock<Duration> = ContinuousClock(),
    decode: @escaping @Sendable (Data, Int) async -> Image? = {
      await Compat.picture($0, longest: $1)
    }
  ) {
    self.id = id
    self.at = at
    self.isSmall = isSmall
    self.host = host
    self.clock = clock
    self.decode = decode
  }

  // MARK: What holds

  /// This device has it, whole or a part of it.
  var isMine: Bool { take != nil }
  var scope: ControlScope? { isMine ? control?.control.scope : nil }
  var isWhole: Bool { scope == .full }
  /// Another device has it, or a page of this one that is closed.
  var isElsewhere: Bool { control?.control.holder == .owner && !isMine }
  /// The owner had it, and no bot goes on there before they give it back.
  var waits: Bool { control?.control.waits == true && !isMine }
  var isAwake: Bool { status?.state == .awake }
  /// There is something to watch: it is awake, and its line is there.
  var isLive: Bool { line == .open && isAwake }
  /// A tap starts it. One that cannot be seen is tried once more.
  var canWake: Bool {
    !isElsewhere && (status?.state == .asleep || status?.state == .unavailable)
  }
  var canTake: Bool { line == .open && isAwake && !isSigning && !isMine }

  // MARK: The line

  func begin() {
    guard work == nil else { return }
    isInFront = true
    start()
  }

  /// The page closes. The Mac hears it at once, so that a take ends now and not in ten minutes.
  func leave() {
    (isInFront, isLooking, picture) = (false, false, nil)
    drop()
    asks?.yield(.background(ComputerBackground()))
    asks?.finish()
    let (work, wire, clock) = (work, wire, clock)
    (self.work, self.asks, self.wire) = (nil, nil, nil)
    visit += 1
    Task {
      try? await clock.sleep(for: Self.farewell)
      wire?.close()
      work?.cancel()
    }
  }

  /// After "gone" and "full", at the wish of the owner.
  func tryAgain() {
    work?.cancel()
    start()
  }

  private func start() {
    line = .opening
    visit += 1
    work = Task { [visit] in await follow(visit) }
  }

  private func follow(_ visit: Int) async {
    var tries = 0
    let mine = { [weak self] in self?.visit == visit && !Task.isCancelled }
    while mine() {
      if let wire = try? await host.watch(id) {
        guard mine() else { return wire.close() }
        if await hear(wire, visit) { tries = 0 }
      }
      guard mine(), line != .gone, line != .full else { return }
      line = .lost
      try? await clock.sleep(for: Self.waits[min(tries, Self.waits.count - 1)])
      tries += 1
    }
  }

  /// Reads until the line ends. True: the Mac has said something on it.
  private func hear(_ wire: any ComputerWire, _ visit: Int) async -> Bool {
    let (words, asks) = AsyncStream.makeStream(of: ComputerAsk.self)
    (self.wire, self.asks) = (wire, asks)
    unheard = 0
    // One after the other, so that nothing overtakes: the take, what is done with it, and the way back.
    Task {
      for await ask in words {
        do { try await wire.send(ask) } catch { break }
      }
      wire.close()
    }
    let beats = Task { [weak self, clock] in
      while true {
        try await clock.sleep(for: Self.beat)
        guard let self, self.isStillThere() else { return wire.close() }
      }
    }
    var hasSpoken = false
    await withTaskCancellationHandler {
      while let word = try? await wire.next(), self.visit == visit {
        hasSpoken = true
        unheard = 0
        guard await hear(word) else { break }
      }
    } onCancel: {
      wire.close()
    }
    beats.cancel()
    asks.finish()
    // After `leave` the last words are still on their way there, and a new visit may have begun.
    guard self.visit == visit else { return hasSpoken }
    wire.close()
    lost()
    return hasSpoken
  }

  private func isStillThere() -> Bool {
    unheard += 1
    if unheard > 2 { return false }
    send(.beat(ComputerBeat()))
    return true
  }

  private func send(_ ask: ComputerAsk) { asks?.yield(ask) }

  private func lost() {
    (asks, wire, isLooking) = (nil, nil, false)
    (isGivingBack, back, asked, isSolving) = (false, nil, nil, false)
    // What was signed goes on when the line is there again. The rest ended with it.
    if take?.secret == nil { take = nil } else { mustResume = true }
  }

  // MARK: What the Mac says

  /// False: this line is over.
  private func hear(_ word: ComputerWord) async -> Bool {
    switch word.tell {
    case .hello(let hello):
      info = hello.info
      fresh = hello.fresh
      line = .open
      look()
    case .status(let new):
      if let before = status?.step, before != new.step, status?.work?.runId == new.work?.runId {
        done = Array((done + [before]).suffix(Self.mostDone))
      } else if status?.work?.runId != new.work?.runId {
        done = []
      }
      status = new
      if new.state != .awake { picture = nil }
    case .control(let new): hear(new)
    case .frame(let frame): await show(frame.meta, word.picture ?? Data())
    case .mode(let mode): isStills = mode.mode == .stills
    case .steps(let list):
      let known = Dictionary(steps.map { ($0.id, $0.image) }) { $1 }
      steps = list.steps.map {
        Step(id: $0.n, at: $0.at, label: $0.label, image: known[$0.n] ?? nil)
      }
    case .step(let one):
      let image = await decode(word.picture ?? Data(), Self.stepEdge)
      if let place = steps.firstIndex(where: { $0.id == one.n }) { steps[place].image = image }
    case .inputAnswer(let said): hear(said)
    case .refused(let refusal): hear(refusal)
    case .closed(let closed):
      switch closed.reason {
      case .gone: line = .gone
      case .viewers: line = .full
      default: break
      }
      return false
    case .beat, .unknown: break
    }
    return true
  }

  private func hear(_ new: ComputerControl) {
    let state = new.control
    control = new
    // Of the time of another device nothing is shown, and nothing from before it either.
    if let shown = picture, shown.meta.gen < state.gen, state.holder == .owner, state.takeId == nil
    {
      picture = nil
    }
    if let id = state.takeId, state.holder == .owner {
      if take?.id == id {
        if mustResume { resume(id, gen: state.gen) }
      } else if let asked, asked.id == id {
        hold(asked)
      } else if isSolving {
        hold(Take(id: id, secret: nil))
      } else {
        // Of a page that is closed. Its secret went with it, so nobody goes on with that one.
        drop()
      }
    } else if take != nil {
      drop()
      note = ""
    }
    if let new = new.check {
      (check, isGivingBack) = (new, false)
    } else if !isMine {
      (check, isGivingBack) = (nil, false)
    }
  }

  private func hold(_ new: Take) {
    (take, asked, isSolving, mustResume) = (new, nil, false, false)
    queue.begin()
    refusedBefore = []
    wasRefused = false
    (steps, done) = ([], [])
    // Another rate holds for the hand of the owner.
    look()
  }

  /// This device has it no more, for whatever reason.
  private func drop() {
    let had = take != nil
    (take, mustResume, isResuming, back, wasRefused) = (nil, false, false, nil, false)
    queue.begin()
    if had { look() }
  }

  private func resume(_ id: String, gen: Int) {
    guard let secret = take?.secret,
      let proof = try? secret.proof(computer: self.id, takeId: id, gen: gen, fresh: fresh)
    else { return drop() }
    // The value of a line counts once.
    mustResume = false
    isResuming = true
    send(.resume(ComputerResume(takeId: id, proof: proof)))
  }

  private func hear(_ said: ComputerInputAnswer) {
    guard let take, take.id == said.takeId else { return }
    queue.answered(said.answer.applied)
    let refused = Set(said.answer.refused)
    if !refused.isEmpty { wasRefused = !refused.subtracting(refusedBefore).isEmpty }
    refusedBefore = refused
    if isResuming, let gen = control?.control.gen {
      isResuming = false
      for batch in queue.again(gen: gen, takeId: take.id) {
        send(.input(ComputerInput(batch: batch)))
      }
    }
    pump()
  }

  private func hear(_ refusal: ComputerRefused) {
    switch refusal.what {
    case "take", "solve": (asked, isSolving) = (nil, false)
    case "resume": return drop()
    case "hand_back": (isGivingBack, back) = (false, nil)
    // The state that follows says why, and the next line sends again what counts.
    case "input", "seen", "steps_get": return
    // The tab of a card may be closed by now. Then the one is shown in which the bot is at work.
    case "want" where at != nil && refusal.code == .notFound:
      at = nil
      return look()
    default: break
    }
    problem = Words.refusal(refusal.code)
  }

  private func show(_ meta: FrameMeta, _ data: Data) async {
    // The next one comes when this one is on the screen, or is not wanted.
    defer { send(.seen(ComputerSeen(n: meta.n))) }
    guard meta.gen >= (control?.control.gen ?? 0), !isElsewhere, isLooking else { return }
    guard let image = await decode(data, Self.largestEdge), isLooking, !isElsewhere else { return }
    picture = Picture(meta: meta, image: image, data: data)
  }

  // MARK: Looking

  /// What this device can show and its line can carry (rule 4 of L54, R-363).
  private func look() {
    guard line == .open, isInFront else { return }
    isLooking = true
    if isSmall {
      let want = ComputerWant(maxEdge: Self.smallEdge, fps: 1, kbps: 1000, small: true)
      return send(.want(want))
    }
    let want =
      switch host.computerWay {
      case .home:
        (edge: Compat.isPhone ? 1280 : Self.largestEdge, fps: isMine ? 15 : 10, kbps: 20_000)
      case .costly: (edge: 1280, fps: 5, kbps: 4000)
      case .relay: (edge: 1000, fps: 5, kbps: 1000)
      }
    send(.want(ComputerWant(maxEdge: want.edge, fps: want.fps, kbps: want.kbps, at: at)))
  }
  static let largestEdge = 1600
  private static let stepEdge = 480
  private static let smallEdge = 320
  private static let mostDone = 2

  func wayChanged() { if isLooking { look() } }

  /// Another tab of the same work. It gives no control and ends none.
  func show(tab: LeaseId) {
    guard !isWhole, tab != at else { return }
    at = tab
    picture = nil
    look()
  }

  /// The app went out of sight or came back. Out of sight a take ends, and nothing is captured. A window of the Mac
  /// that is only behind another one still shows the picture, but keys and pointer are not its own any more.
  func moved(to phase: ScenePhase) {
    switch phase {
    case .active:
      isInFront = true
      if line == .open, !isLooking { look() }
    case .inactive:
      // The question for the face lies over the app too.
      guard !Compat.isPhone, isMine, !isSigning else { return }
      send(.background(ComputerBackground()))
      drop()
    case .background:
      isInFront = false
      isLooking = false
      picture = nil
      drop()
      send(.background(ComputerBackground()))
    @unknown default: break
    }
  }

  func readSteps() { if line == .open { send(.stepsGet(ComputerStepsGet())) } }

  // MARK: What the owner does

  /// `force`: takes it from another device, whose name they have seen.
  func takeOver(from bot: String?, force: Bool = false, scope: OwnerTakeover.Scope = .full) async {
    guard canTake, let gen = control?.control.gen else { return }
    isSigning = true
    defer { isSigning = false }
    let new = Take(id: UUID().uuidString.lowercased(), secret: TakeSecret())
    guard let hash = new.secret?.hash else { return }
    let body = OwnerTakeover(
      expiresAt: 0, epoch: 0, deviceId: "", nonce: "", computer: id, takeId: new.id, gen: gen,
      resumeHash: hash, force: force, scope: scope, record: false)
    do {
      let owner = try await host.signTake(body, reason: ComputerWords.reason(bot, scope)) {
        [weak self] in self?.control?.control.gen == gen && self?.line == .open
      }
      asked = new
      send(.take(ComputerTake(owner: owner)))
    } catch WorkspaceError.notSigned {} catch WorkspaceError.askedNoLonger {
      problem = Words.refusal(.staleControl)
    } catch { problem = Words.problem(error) }
  }

  /// Without a face, and only where nobody is signed in: the check of a site, or a public page.
  func solve(_ scope: ComputerSolve.Scope) {
    guard canTake else { return }
    isSolving = true
    send(.solve(ComputerSolve(scope: scope)))
  }

  func act(_ events: [InputEvent]) {
    guard isMine, !isGivingBack, !events.isEmpty else { return }
    queue.add(events, on: picture?.meta.n ?? 0)
    pump()
  }

  private func pump() {
    guard let take, let gen = control?.control.gen, !mustResume, !isResuming else { return }
    for batch in queue.next(gen: gen, takeId: take.id) {
      send(.input(ComputerInput(batch: batch)))
    }
    guard let back, queue.isEmpty else { return }
    self.back = nil
    send(.handBack(back))
  }

  /// `see`: the bot may see what is still there. `close`: it is closed first.
  func handBack(see: Bool? = nil, close: Bool? = nil) {
    guard line == .open, isMine || waits, !isGivingBack else { return }
    let words = note.trimmingCharacters(in: .whitespacesAndNewlines)
    let word = ComputerHandBack(
      line: words.isEmpty ? nil : String(words.prefix(Self.longestNote)), see: see, close: close)
    (isGivingBack, check) = (true, nil)
    // What was typed last still goes there before.
    guard isMine else { return send(.handBack(word)) }
    back = word
    pump()
  }
  static let longestNote = 1000

  func keepIt() { check = nil }
  func pause() { send(.pause(ComputerPause())) }
  func goOn() { send(.resumeRun(ComputerResumeRun())) }
  func stop() { send(.stop(ComputerStop())) }
  func stopRecording() { send(.recordStop(ComputerRecordStop())) }

  func wake() async {
    isWaking = true
    defer { isWaking = false }
    do { try await host.wake(id) } catch { problem = Words.problem(error) }
  }
}
