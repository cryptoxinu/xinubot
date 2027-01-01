import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuSpeech

/// Decides when this Mac listens for the name of a bot: when the owner has switched it on, the Mac is awake and open, and
/// nobody else of this app has the microphone. It lives as long as the app and needs no window.
@MainActor @Observable
public final class WakeDesk {
  public enum State: Sendable, Equatable {
    case off
    case waiting(Why)
    case listening
    /// A name was said. What comes after it is still being heard, or its talk opens.
    case called(Slug)
    case stuck(No)
  }

  /// Why it does not listen now although it is switched on. It begins by itself when that is over.
  public enum Why: Sendable, Equatable {
    /// A talk or a meeting has the microphone.
    case busy
    /// The Mac sleeps or is locked.
    case away
    /// The app was not open since its start, so it knows no names.
    case noNames
    case loading
    /// macOS has its question on the screen.
    case asking
  }
  public enum No: Sendable, Equatable { case refused, unsupported, failed }
  public enum Hold: Sendable { case asleep, locked, otherAccount }

  public private(set) var state: State = .off
  /// What the owner said after a name that led nowhere. It goes with the next call.
  public private(set) var lost: String?
  public let options: WakeOptions

  /// Opens the talk with this bot and says there what was said. False: it could not.
  @ObservationIgnored public var onCall: (WakeCall) async -> Bool = { _ in false }

  @ObservationIgnored private let gear: WakeGear
  @ObservationIgnored private let sign: EarSign
  @ObservationIgnored private let clock: any Clock<Duration>
  @ObservationIgnored private let locale: () -> Locale
  @ObservationIgnored private var names: [WakeName] = []
  @ObservationIgnored private var holds: Set<Hold> = []
  /// A talk is on its way and takes the microphone in a moment.
  @ObservationIgnored private var isHandingOver = false
  @ObservationIgnored private var ear: (names: [WakeName], work: Task<Void, Never>)?
  /// The one before gives the microphone back first.
  @ObservationIgnored private var last: Task<Void, Never>?
  @ObservationIgnored private var following: Task<Void, Never>?
  /// What belongs to an earlier ear finds another number here.
  @ObservationIgnored private var session = 0

  /// So often it looks whether the talk has the microphone, which is ten seconds in all.
  private static let looks = 50
  /// So long the owner waits at most until somebody has read whether a bot was asked.
  private static let longestRead: Duration = .seconds(2)
  private static let pauses: [Duration] = [.seconds(2), .seconds(10), .seconds(60)]

  public init(
    gear: WakeGear, options: WakeOptions, sign: EarSign = .shared,
    clock: any Clock<Duration> = ContinuousClock(),
    locale: @escaping () -> Locale = { TalkSettings.language() }
  ) {
    self.gear = gear
    self.options = options
    self.sign = sign
    self.clock = clock
    self.locale = locale
  }

  private struct Around: Sendable, Equatable {
    let isBusy: Bool
    let values: WakeOptions.Values
  }
  private var around: Around {
    Around(
      isBusy: sign.isTalking || sign.ears.contains(.live) || sign.ears.contains(.meeting),
      values: options.values)
  }

  public func start() {
    guard following == nil else { return }
    following = Task { [weak self] in
      for await _ in Observations({ [weak self] in self?.around }) {
        guard !Task.isCancelled, let self else { return }
        self.look()
      }
    }
  }

  /// The app quits, and the microphone is free when this returns.
  public func stop() async {
    following?.cancel()
    following = nil
    hush(.off)
    await last?.value
  }

  // MARK: What it goes by

  /// The bots as they are called now. They stay in memory while the app closes itself, for a name opens it again.
  public func know(_ names: [WakeName]) {
    guard names != self.names else { return }
    self.names = names
    look()
  }
  public func hold(_ why: Hold, _ isOn: Bool) {
    if isOn { holds.insert(why) } else { holds.remove(why) }
    look()
  }
  /// The owner is back in the app, perhaps from System Settings.
  public func again() {
    guard case .stuck = state else { return }
    hush(.waiting(.loading))
    look()
  }

  /// This Mac belongs to no bots any more.
  public func forget() {
    (names, lost) = ([], nil)
    options.set(all: false)
    look()
  }

  // MARK: The switches

  public var isOn: Bool { options.isOn }
  func has(_ bot: Slug) -> Bool { options.has(bot) }
  public func set(all isOn: Bool) {
    options.set(all: isOn)
    look()
  }
  func set(_ bot: Slug, _ isOn: Bool) {
    options.set(bot, isOn, of: names.map(\.bot))
    look()
  }
  func openSettings() { gear.openSettings() }

  // MARK: Listening

  private func look() {
    guard options.isOn else { return hush(.off) }
    let wanted = names.filter { options.has($0.bot) }
    guard !wanted.isEmpty else { return hush(.waiting(.noNames)) }
    guard holds.isEmpty else { return hush(.waiting(.away)) }
    // A call that is being handed over keeps its sign until the talk has the microphone.
    guard !isHandingOver else { return }
    guard !around.isBusy else { return hush(.waiting(.busy)) }
    guard ear?.names != wanted else { return }
    hush(.waiting(.loading))
    let (before, session) = (last, session)
    let work = Task { [weak self] in
      await before?.value
      await self?.listen(for: wanted, session)
    }
    ear = (names: wanted, work: work)
    last = work
  }

  private func hush(_ next: State) {
    if ear != nil {
      ear?.work.cancel()
      ear = nil
      session += 1
    }
    show(next)
  }

  private func show(_ next: State) {
    guard state != next else { return }
    let (was, isNow) = (Self.hears(state), Self.hears(next))
    state = next
    if was != isNow { gear.staysAwake(isNow) }
    sign.set(.wake, next == .listening)
    if case .called = next { sign.set(.called, true) } else { sign.set(.called, false) }
  }
  private static func hears(_ state: State) -> Bool {
    switch state {
    case .listening, .called: true
    case .off, .waiting, .stuck: false
    }
  }

  private func listen(for names: [WakeName], _ session: Int) async {
    guard session == self.session else { return }
    let locale = locale()
    while await !isReady(locale, session) {
      guard session == self.session else { return }
      guard state == .stuck(.failed) else {
        // Only the owner can change that, and then it is tried anew.
        self.ear = nil
        return
      }
      try? await clock.sleep(for: Self.pauses[Self.pauses.count - 1])
      guard session == self.session else { return }
    }
    let ear = NameEar(source: gear.source, writer: gear.writer)
    var fails = 0
    while session == self.session {
      show(.listening)
      let began = clock.stamp()
      do {
        let call = try await ear.next(of: names, in: locale) { [weak self] bot in
          Task { @MainActor [weak self] in self?.heard(bot, session) }
        }
        guard session == self.session else { return }
        self.ear = nil
        self.session += 1
        return await handOver(call)
      } catch {
        guard session == self.session else { return }
        // It went well for a while: other headphones, and no lasting trouble.
        fails = began() > .seconds(60) ? 1 : fails + 1
        show(.stuck(.failed))
        try? await clock.sleep(for: Self.pauses[min(fails, Self.pauses.count) - 1])
      }
    }
  }

  private func isReady(_ locale: Locale, _ session: Int) async -> Bool {
    func stuck(_ no: No) -> Bool {
      if session == self.session { show(.stuck(no)) }
      return false
    }
    switch gear.microphone.permission {
    case .granted: break
    case .denied: return stuck(.refused)
    case .notAsked:
      show(.waiting(.asking))
      guard await gear.microphone.ask() else { return stuck(.refused) }
      guard session == self.session else { return false }
    }
    switch await gear.writer.availability(for: locale) {
    case .ready: break
    case .microphoneDenied: return stuck(.refused)
    case .unsupportedLocale, .unsupportedDevice: return stuck(.unsupported)
    case .needsDownload, .downloading:
      if session == self.session { show(.waiting(.loading)) }
      do { try await gear.writer.makeReady(for: locale) } catch { return stuck(.failed) }
    }
    return session == self.session
  }

  private func heard(_ bot: Slug?, _ session: Int) {
    if session == self.session, Self.hears(state) { show(bot.map(State.called) ?? .listening) }
  }

  // MARK: A call

  private func handOver(_ call: WakeCall) async {
    (isHandingOver, lost) = (true, nil)
    show(.called(call.bot))
    let call = await read(call)
    let isThere = await onCall(call)
    if isThere, !call.asks {
      // Its words are in the field, and nobody listens there.
    } else if isThere {
      // The talk takes a moment until it has the microphone. After it ends this listens again.
      for _ in 0..<Self.looks where !around.isBusy {
        guard (try? await clock.sleep(for: .milliseconds(200))) != nil else { break }
      }
    } else if !call.words.isEmpty {
      lost = call.words
    }
    isHandingOver = false
    look()
  }

  /// With whether its words ask for something. When nobody can say they go: a name at the beginning is most often a call,
  /// and an act with weight asks the owner first in any case.
  private func read(_ call: WakeCall) async -> WakeCall {
    guard !call.words.isEmpty, let name = names.first(where: { $0.bot == call.bot })?.name else {
      return call
    }
    let (reader, clock, limit) = (gear.reader, clock, Self.longestRead)
    let asks = await withTaskGroup(of: Bool?.self) { group in
      group.addTask { await reader.asks(call.words, of: name) }
      group.addTask {
        try? await clock.sleep(for: limit)
        return nil
      }
      defer { group.cancelAll() }
      return await group.next() ?? nil
    }
    return WakeCall(bot: call.bot, words: call.words, asks: asks ?? true)
  }
}

extension Clock where Duration == Swift.Duration {
  /// How long it is since now.
  fileprivate func stamp() -> () -> Swift.Duration {
    let from = now
    return { from.duration(to: now) }
  }
}
