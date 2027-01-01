import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuSpeech
import XinuStore
import XinuSync

/// One call in front of the owner: what is said in it, and their own place on the line. It lives as long as the app is
/// open, so whoever speaks in a call can look something up on another page. No sound and no word of it is kept here.
@MainActor @Observable
final class CallTalk {
  enum Sound: Equatable {
    case off
    /// It connects, or connects again by itself.
    case opening
    case hears
    /// The owner is on their way to the line, and the bot still speaks.
    case taking
    case speaks

    var isOn: Bool { self != .off }
  }

  let id: ActionId
  private(set) var record: CardRecord?
  private(set) var isLoaded = false
  /// In the order in which it was said. The words of a sentence can come after the answer to it.
  private(set) var lines: [CallLine] = []
  private(set) var isOver = false
  private(set) var sound = Sound.off
  /// The owner said no to the microphone, and only the system can change that.
  private(set) var isRefused = false
  /// They chose to have their telephone rung instead of speaking in the app.
  private(set) var ringsPhone = false
  /// What the owner has asked for and the Mac has not carried out yet.
  private(set) var asking: CallAct?
  var problem: String?

  @ObservationIgnored let host: any CallsHost
  @ObservationIgnored private let gear: CallGear?
  @ObservationIgnored private let clock: any Clock<Duration>
  @ObservationIgnored private var rev = 0
  @ObservationIgnored private var readers = 0
  @ObservationIgnored private var reading: [Task<Void, Never>] = []
  @ObservationIgnored private var hearing: Task<Void, Never>?
  @ObservationIgnored private var speaking: Task<Void, Never>?
  @ObservationIgnored private var interrupting: Task<Void, Never>?
  @ObservationIgnored private var wire: (any CallWire)?
  @ObservationIgnored private var asks: AsyncStream<CallSoundAsk>.Continuation?
  /// Counts how often the sound was opened, so that nothing of an earlier time reaches this one.
  @ObservationIgnored private var visit = 0
  @ObservationIgnored private var unheard = 0
  /// The Mac has let this device onto the line that is open now.
  @ObservationIgnored private var isLetIn = false
  @ObservationIgnored private var waiting = 0
  @ObservationIgnored private var piece = 0
  /// The owner wants to speak, and the line has not let them in yet.
  @ObservationIgnored private var wantsToSpeak = false
  @ObservationIgnored private var lostAt: ContinuousClock.Instant?
  @ObservationIgnored private var entering: Task<Void, Never>?
  @ObservationIgnored private var showing: Task<Void, Never>?
  /// All of the text came once more at the end of the call. A text that is not kept can be read at no other time.
  @ObservationIgnored private var hasLast = false

  private static let waits: [Duration] = [
    .milliseconds(200), .milliseconds(500), .seconds(1), .seconds(2), .seconds(4),
  ]
  private static let beat: Duration = .milliseconds(900)
  /// The Mac holds the place of the owner for so long after their line was lost. Later the bot has gone on.
  private let held: Duration
  /// For so long the owner waits to be let onto the line, or for the card to show what they asked for.
  private let patience: Duration
  /// More than this is too old to be said.
  private static let mostWaiting = 12

  init(
    _ id: ActionId, host: any CallsHost, gear: CallGear?,
    held: Duration = .milliseconds(2400), patience: Duration = .seconds(8),
    clock: any Clock<Duration> = ContinuousClock()
  ) {
    self.held = held
    self.patience = patience
    self.id = id
    self.host = host
    self.gear = gear
    self.clock = clock
  }

  // MARK: What holds

  var call: CallCard? { if case .call(let call)? = record?.body { call } else { nil } }
  /// Somebody is on the line with the bot or with the owner.
  var isLive: Bool { !isOver && call?.live != nil && call?.step != .over }
  var ownerIsOn: Bool { sound == .speaks || call?.live?.owner == .on }
  /// Their telephone rings.
  var ownerIsCalled: Bool { call?.live?.owner == .called }
  var canHear: Bool { gear != nil && isLive }
  /// Where the owner says yes to the microphone after a no.
  func openSettings() { gear?.openSettings() }

  // MARK: The card and the text

  /// A page opens. Several may show the same call.
  func begin() {
    readers += 1
    guard readers == 1 else { return }
    // Whoever reads first and listens then can miss a line.
    let (cards, news) = (host.card(ofCall: id), host.callNews)
    reading = [
      Task { [weak self] in for await record in cards { self?.shows(record) } },
      Task { [weak self] in
        await self?.read()
        for await one in news { await self?.hear(one) }
      },
      Task { [weak self, host] in
        if let view = try? await host.callsView() { self?.ringsPhone = view.takes == .phone }
      },
    ]
  }

  func leave() {
    readers -= 1
    guard readers == 0 else { return }
    for task in reading { task.cancel() }
    reading = []
    if sound != .speaks, sound != .taking { silence() }
    // What was not kept is not kept here either, and what was kept is read again.
    if isOver { forgetsText() }
  }

  private func forgetsText() { (lines, rev, hasLast) = ([], 0, false) }

  private func shows(_ new: CardRecord?) {
    let (hadText, owner) = (call?.hasText == true, call?.live?.owner)
    let isGone = new == nil && record != nil
    (record, isLoaded) = (new, true)
    // It was removed, or its words were.
    if isGone || hadText && call?.hasText != true { forgetsText() }
    guard let call else { return asked(nil) }
    guard call.step == .over else { return shows(owner: owner, now: call.live) }
    asked(nil)
    ends()
    guard !hasLast, reading.count < 4 else { return }
    // The last text comes on another way than the card. When it does not come, the Mac says what there is.
    reading.append(
      Task { [weak self, clock] in
        try? await clock.sleep(for: Self.waits[3])
        guard !Task.isCancelled, let self, !self.hasLast else { return }
        await self.read()
      })
  }

  private func shows(owner before: CallLive.Owner?, now live: CallLive?) {
    guard let live, live.owner != before else { return }
    if asking == .ring || asking == .handBack { asked(nil) }
    // On their way into the call through the app, they need no telephone.
    guard before == .called, live.owner == nil, sound != .taking, sound != .speaks else { return }
    problem = "Your phone was not answered, so your bot goes on. You can let it ring again."
  }

  private func hear(_ news: CallNews) async {
    switch news {
    case .linked: await read()
    case .now(let now) where now.callId == id:
      // All of it from its beginning: at the end of a call, and after the Mac has started anew.
      if now.before == 0 { forgetsText() }
      // Something came that this device did not hear.
      if now.before > rev { return await read() }
      take(now.lines)
      rev = max(rev, now.rev)
      guard now.over == true else { return }
      hasLast = true
      ends()
    case .now: break
    }
  }

  private func read() async {
    var tries = 0
    while !Task.isCancelled {
      do {
        let from = rev
        let text = try await host.text(ofCall: id, after: from)
        // Something newer came on the stream meanwhile.
        if hasLast { return }
        if rev != from { continue }
        // The numbers of a Mac that was restored begin again.
        if text.rev < rev {
          forgetsText()
          continue
        }
        take(text.lines)
        rev = text.rev
        if text.more == true { continue }
        guard text.isOver else { return }
        // It was not kept, and its end did not reach this device: what stands here may have been said otherwise.
        if !text.isKept { lines = [] }
        ends()
        return
      } catch DaemonError.refused(_) { return } catch {
        // Without a link the next one says so, and it is read then.
        guard host.link.isLive, tries < Self.waits.count else { return }
        try? await clock.sleep(for: Self.waits[tries])
        tries += 1
      }
    }
  }

  private func take(_ new: [CallLine]) {
    guard !new.isEmpty else { return }
    var all = Dictionary(lines.map { ($0.n, $0) }) { $1 }
    for line in new where line.rev >= all[line.n]?.rev ?? 0 { all[line.n] = line }
    lines = all.values.filter { !$0.text.isEmpty }.sorted { ($0.at, $0.n) < ($1.at, $1.n) }
  }

  private func ends() {
    isOver = true
    // Nobody hears the rest of these any more.
    for at in lines.indices where lines[at].state == .hearing { lines[at].state = .cut }
    silence()
  }

  // MARK: What the owner asks of the Mac

  /// Goes to the Mac now or not at all, as a wish in a call is worth nothing later. True: the Mac has taken it.
  func tell(_ answer: CallAnswer, as act: CallAct) async -> Bool {
    let isLine = [.ring, .handBack, .hangUp].contains(act)
    guard let record, !isLine || asking == nil || act == .hangUp else { return false }
    let owner = call?.live?.owner
    if isLine { asked(act) }
    do {
      _ = try await host.now(Self.mutation(answer, on: record, as: act))
    } catch {
      if asking == act { asked(nil) }
      if !(error is CancellationError) { problem = Words.problem(error) }
      return false
    }
    guard isLine, asking == act else { return true }
    if !isLive || act != .hangUp && call?.live?.owner != owner {
      asked(nil)
    } else {
      waitsForCard()
    }
    return true
  }

  private static func mutation(_ answer: CallAnswer, on card: CardRecord, as act: CallAct)
    -> Mutation
  {
    Mutation(
      kind: act == .hangUp ? .cancel : .answer, route: "POST /cards/\(card.id)/answer",
      body: ["answer": answer.json], threadId: card.threadId, cardId: card.id)
  }

  /// From the cover of the app, where no page of the call can be seen and the sync stands still. Nobody is heard through
  /// this device after it, also where the Mac could not be told.
  private func hangsUp() async {
    if let record {
      do {
        try await host.alone(Self.mutation(.hangUp(CallHangUp()), on: record, as: .hangUp))
      } catch { problem = Words.problem(error) }
    }
    silence()
  }

  private func asked(_ act: CallAct?) {
    showing?.cancel()
    (showing, asking) = (nil, act)
  }

  /// The Mac took it, and the card says so in a moment.
  private func waitsForCard() {
    showing = Task { [weak self, clock, patience] in
      try? await clock.sleep(for: patience)
      guard !Task.isCancelled, let self else { return }
      self.asking = nil
      self.problem = "Your Mac has not done it yet. You can try again."
    }
  }

  // MARK: The sound

  func listen() {
    guard canHear, hearing == nil else { return }
    open()
  }

  /// The microphone is open before the line is asked, so that nobody waits between the bot and the owner.
  func takeOver() async {
    guard canHear, let gear, sound != .speaks, sound != .taking else { return }
    if gear.microphone.permission == .notAsked { _ = await gear.microphone.ask() }
    isRefused = gear.microphone.permission != .granted
    guard !isRefused, isLive else { return }
    wantsToSpeak = true
    let isOpen = sound == .hears
    sound = .taking
    waitsForLine()
    // A phone that is locked in this moment stays on the line.
    host.line(isOn: true) { [weak self] in await self?.hangsUp() }
    guard await opensMicrophone(gear) else { return }
    if isOpen { say(.take(CallSoundTake())) } else if hearing == nil { open() }
  }

  /// The bot goes on, and knows what was said. The owner still listens.
  func handBack() {
    guard sound == .speaks || sound == .taking else { return }
    say(.give(CallSoundGive()))
    stopsSpeaking()
    sound = hearing == nil ? .off : wire != nil && isLetIn ? .hears : .opening
    Task { [gear, isOn = sound.isOn] in
      if isOn { try? await gear?.sound.listen() } else { await gear?.sound.end() }
    }
  }

  /// This device is silent. When the owner spoke through it, the bot goes on.
  func silence() {
    guard sound.isOn || hearing != nil else { return }
    if sound == .speaks || sound == .taking { say(.give(CallSoundGive())) }
    stopsSpeaking()
    visit += 1
    asks?.finish()
    let (wire, clock) = (wire, clock)
    hearing = nil
    (asks, self.wire, sound, lostAt) = (nil, nil, .off, nil)
    Task { [gear] in
      await gear?.sound.end()
      // The last word is still on its way.
      try? await clock.sleep(for: .milliseconds(300))
      wire?.close()
    }
  }

  /// Nobody waits before a line that lets no one in.
  private func waitsForLine() {
    entering?.cancel()
    entering = Task { [weak self, clock, patience] in
      try? await clock.sleep(for: patience)
      guard !Task.isCancelled, let self, self.sound == .taking else { return }
      self.problem = "You could not be put on the line, so your bot goes on. You can try again."
      self.handBack()
    }
  }

  private func stopsSpeaking() {
    wantsToSpeak = false
    entering?.cancel()
    entering = nil
    speaking?.cancel()
    interrupting?.cancel()
    (speaking, interrupting) = (nil, nil)
    host.line(isOn: false, hangsUp: nil)
  }

  private func opensMicrophone(_ gear: CallGear) async -> Bool {
    do {
      let voice = try await gear.sound.speak()
      // They have changed their mind, or the call is over.
      guard wantsToSpeak else { return false }
      speaking?.cancel()
      interrupting?.cancel()
      speaking = Task { [weak self] in
        for await piece in voice {
          guard !Task.isCancelled else { return }
          self?.said(piece)
        }
        guard !Task.isCancelled else { return }
        self?.lostMicrophone()
      }
      interrupting = Task { [weak self, events = gear.audio.events] in
        for await event in events where event == .interrupted || event == .inputLost {
          guard !Task.isCancelled else { return }
          self?.lostMicrophone()
        }
      }
      return true
    } catch {
      lostMicrophone()
      return false
    }
  }

  private func said(_ sound: Data) {
    guard self.sound == .speaks, waiting < Self.mostWaiting else { return }
    piece += 1
    waiting += 1
    say(.sound(CallSoundSaid(n: piece, data: sound.base64EncodedString())))
  }

  /// Another call took it, or it was pulled out. The bot goes on, so nobody there waits.
  private func lostMicrophone() {
    guard wantsToSpeak || sound == .speaks else { return }
    problem = "The microphone went away, so your bot goes on with the call."
    handBack()
  }

  private func say(_ ask: CallSoundAsk) { asks?.yield(ask) }

  private func open() {
    visit += 1
    if sound == .off { sound = .opening }
    hearing = Task { [weak self, visit] in await self?.follow(visit) }
  }

  private func follow(_ visit: Int) async {
    var tries = 0
    let mine = { [weak self] in self?.visit == visit && !Task.isCancelled }
    if !wantsToSpeak { try? await gear?.sound.listen() }
    while mine() {
      if let wire = try? await host.sound(ofCall: id) {
        guard mine() else { return wire.close() }
        if await hear(wire, visit) { tries = 0 }
      }
      guard mine() else { return }
      lost()
      try? await clock.sleep(for: Self.waits[min(tries, Self.waits.count - 1)])
      tries += 1
      if wantsToSpeak, let lostAt, lostAt.duration(to: .now) > held { givesUp() }
    }
  }

  private func lost() {
    (asks, wire) = (nil, nil)
    lostAt = lostAt ?? .now
    if sound == .speaks {
      sound = .taking
      waitsForLine()
    }
    if sound == .hears { sound = .opening }
  }

  private func givesUp() {
    problem = "Your line was lost, so your bot goes on. You can take over again."
    stopsSpeaking()
    sound = .opening
    Task { [gear] in try? await gear?.sound.listen() }
  }

  /// Reads until the line ends. True: the Mac had let this device onto it.
  private func hear(_ wire: any CallWire, _ visit: Int) async -> Bool {
    let (words, asks) = AsyncStream.makeStream(of: CallSoundAsk.self)
    (self.wire, self.asks, unheard, waiting, isLetIn) = (wire, asks, 0, 0, false)
    // One after the other: what the owner says never comes before they have asked for the line.
    Task { [weak self] in
      for await ask in words {
        do { try await wire.send(ask) } catch { break }
        if case .sound = ask { self?.waiting -= 1 }
      }
      if self?.visit == visit { wire.close() }
    }
    let beats = Task { [weak self, clock] in
      while true {
        try await clock.sleep(for: Self.beat)
        guard let self, self.isStillThere() else { return wire.close() }
      }
    }
    await withTaskCancellationHandler {
      while let word = try? await wire.next(), self.visit == visit {
        unheard = 0
        guard await hear(word) else { break }
      }
    } onCancel: {
      wire.close()
    }
    beats.cancel()
    asks.finish()
    if self.visit == visit { wire.close() }
    return isLetIn
  }

  private func isStillThere() -> Bool {
    unheard += 1
    if unheard > 4 { return false }
    say(.beat(CallSoundBeat()))
    return true
  }

  /// False: this line is over.
  private func hear(_ word: CallWord) async -> Bool {
    switch word.tell {
    case .hello:
      isLetIn = true
      // The Mac does not hold their place any more.
      if wantsToSpeak, let lostAt, lostAt.duration(to: .now) > held { givesUp() }
      if wantsToSpeak { say(.take(CallSoundTake())) } else { sound = .hears }
      lostAt = nil
    case .owner(let owner):
      if owner.speaks {
        guard wantsToSpeak else {
          say(.give(CallSoundGive()))
          return true
        }
        entering?.cancel()
        sound = .speaks
      } else if sound == .speaks {
        // Another device of the owner took it over, or they gave it back there.
        stopsSpeaking()
        sound = .hears
        try? await gear?.sound.listen()
      }
    case .sound: if let piece = word.sound { await gear?.sound.play(piece) }
    case .refused(let refusal):
      problem = refusal.message
      guard sound == .taking else { break }
      stopsSpeaking()
      sound = .hears
      try? await gear?.sound.listen()
    case .closed(let closed):
      // Over or not there: the text and the card say what came of it.
      if closed.reason == .over || closed.reason == .gone && !isLive { silence() }
      return false
    case .beat, .unknown: break
    }
    return true
  }
}
