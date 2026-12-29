import Darwin
import Foundation
import HostLine
import MacCore

/// What the helper reads and does in the macOS around it.
public protocol GuestSystem: Sendable {
  var os: String { get }
  /// UTC milliseconds.
  func now() -> Int
  func setClock(_ now: Int)
  /// Somebody is signed in, and their desktop stands.
  func session() -> (isSignedIn: Bool, hasDesktop: Bool)
  func inside() -> Inside?
  func shutDown()
  /// Takes the helper from the read-only disk in the place of this one, when it is signed by the same hand. Then this
  /// program ends, and launchd starts the other.
  func replaceHelper()
}

/// Our small program inside the bot's Mac (L60, rule 23). It holds no key, and does four things for the host: it sets the
/// clock, says how it stands, takes a newer copy of itself from the host's disk, and shuts the guest down. Everything else that comes over the link says nothing to it.
public actor GuestHelper {
  public static let version = HelperKit.version
  /// Where every program in the guest finds the proxy, on its own loopback.
  public static let proxyPort: UInt16 = 3128
  static let lookEvery: Double = 1
  /// Looks between two words when nothing has changed.
  static let looks = 60
  static let asks = 5

  private let system: any GuestSystem
  private let clock: any HostClock
  private let ask: @Sendable () -> Bool
  /// Our helper in the account for work. Nil: this guest has none.
  private let work: (any WorkDoor)?
  private var toldWork: String?
  private var host: LineChannel?
  private var told: (isSignedIn: Bool, hasDesktop: Bool)?
  private var quiet = 0
  /// All connections share one budget, even if the disk never holds the promised kit.
  private var replacements = 0
  private var retry: Task<Void, Never>?
  static let replacementLimit = 6
  static let retryAfter: Double = 5

  private func retryReplacement() async {
    // Success exits this process. Only a failed attempt returns.
    while replacements < Self.replacementLimit {
      guard (try? await clock.sleep(seconds: Self.retryAfter)) != nil, !Task.isCancelled
      else { return }
      replacements += 1
      system.replaceHelper()
    }
  }

  private func stopRetry() {
    retry?.cancel()
    retry = nil
  }

  /// `ask` asks the proxy once through the port that all programs here use.
  public init(
    system: any GuestSystem, clock: any HostClock, work: (any WorkDoor)? = nil,
    ask: @escaping @Sendable () -> Bool = {
      Passage.ask(port: GuestHelper.proxyPort)
    }
  ) {
    self.system = system
    self.clock = clock
    self.ask = ask
    self.work = work
  }

  /// A connection of the host. The newest one counts.
  public func serve(_ end: Int32) async {
    let channel = LineChannel(descriptor: end, longest: GuestWord.longest)
    stopRetry()
    host?.close(.exit)
    host = channel
    for await line in channel.lines where host === channel {
      if let word = try? JSONDecoder().decode(HostWord.self, from: line) { take(word) }
    }
    if host === channel {
      stopRetry()
      host = nil
    }
  }

  /// Says every change at once, and how it stands each minute.
  public func watch() async {
    while (try? await clock.sleep(seconds: Self.lookEvery)) != nil {
      quiet += 1
      let now = system.session()
      let isNew = (told.map({ $0 != now }) ?? true) || work?.shown != toldWork
      if quiet >= Self.looks || isNew { say() }
    }
  }

  private func take(_ word: HostWord) {
    if let now = word.now {
      system.setClock(now)
      say()
    }
    if word.way == true { askOnce() }
    if word.work == true, let desk = word.desk { work?.show(WorkValue.of(desk)) }
    if let kit = word.kit, kit != Self.version, retry == nil, replacements < Self.replacementLimit {
      if replacements == 0 {
        replacements += 1
        system.replaceHelper()
      }
      retry = Task { await retryReplacement() }
    }
    if word.stop == true { system.shutDown() }
  }

  /// It blocks, so it has a thread of its own. What comes back the host sees itself.
  private func askOnce() {
    Thread.detachNewThread { [ask] in
      for _ in 0..<Self.asks {
        if ask() { return }
        sleep(1)
      }
    }
  }

  private func say() {
    let (now, shown) = (system.session(), work?.shown)
    let word = GuestWord(
      helper: Self.version, os: system.os, isSignedIn: now.isSignedIn, hasDesktop: now.hasDesktop,
      now: system.now(), inside: system.inside(), work: shown)
    guard let host, let line = try? JSONEncoder().encode(word) else { return }
    host.send(line)
    told = now
    toldWork = shown
    quiet = 0
  }
}
