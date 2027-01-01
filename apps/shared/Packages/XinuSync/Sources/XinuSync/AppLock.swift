import Foundation
import Observation
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuSigning
import XinuStore
import XinuVerify

/// Whose face it is that opens, and for which daemon.
struct LockOwner: Sendable {
  let vault: any KeyVault
  let keys: KeyRef
  let deviceId: DeviceId
  let epoch: Int
}

/// The lock of the app (R-703). The owner looks at the app once, and what they order after that is proved with a key that
/// only the open app has. It counts the idle time itself and drops the key when it closes; the daemon is told nothing.
///
/// Whatever goes wrong here ends in an order without a proof. That is what an app without a lock sends, and an act with
/// weight then waits on the sheet that was there before. Nothing is ever refused or lost for the lock's sake.
@MainActor @Observable
public final class AppLock {
  /// Nil where the daemon has no lock, or none that this app has heard of. Then the app works as it did.
  public private(set) var known: KnownLock?
  /// There is a lock, and the owner has not switched it off.
  public var isOn: Bool { known?.isOn == true }
  /// What the owner orders now is proved.
  public private(set) var isOpen = false
  /// Closing the app dismisses the question on whichever screen asked.
  @ObservationIgnored private(set) weak var pinQuestion: PinQuestion?

  /// The daemon did not take the last opening. Asking again would lead to the same, so nothing more is asked until the app
  /// is closed and opened.
  @ObservationIgnored private(set) var isRefused = false
  /// The owner was asked since the app came to the front.
  @ObservationIgnored var hasAsked = false
  /// So many times the app was closed. What the owner was asked before the last time opens nothing any more: whoever holds
  /// the phone now has to be asked again.
  @ObservationIgnored private(set) var closings = 0
  /// So many times a face was not the owner's, which the daemon has not heard yet.
  @ObservationIgnored private(set) var unknownFaces = 0
  @ObservationIgnored private(set) var look: (any KeptLook)?
  @ObservationIgnored private var key: SessionKey?
  /// It is signed and no outbox has it yet.
  @ObservationIgnored private var opening: Mutation?
  @ObservationIgnored private var asking: Task<Opened, Never>?
  @ObservationIgnored private var idling: Task<Void, Never>?
  @ObservationIgnored private let clock: any Clock<Duration>
  @ObservationIgnored private let now: @Sendable () -> Date

  /// As long as an order counts, so that both can wait for a connection together.
  static let openingCounts: TimeInterval = 24 * 60 * 60

  init(clock: any Clock<Duration>, now: @escaping @Sendable () -> Date) {
    self.clock = clock
    self.now = now
  }

  /// What came of asking for the face or the finger.
  enum Opened: Sendable, Equatable {
    case yes
    /// The owner put the question away.
    case cancelled
    /// It was somebody else's, or it was not recognised.
    case notRecognised
    /// It cannot be asked for now: no sensor, a changed face, a lid that is closed.
    case impossible
  }

  // MARK: What the daemon says

  /// Of another lock than the one before: it is off now, or there is none.
  func heard(_ known: KnownLock?) {
    if self.known != known { self.known = known }
    // Nobody has closed it: there is only nothing left to open.
    guard isOn else { return drop() }
    if isOpen { touched() }
  }

  /// `id`: the session that the daemon does not know, or whose proof it does not take. Nil: whichever is open.
  func forget(session id: String?) {
    guard let key, id == nil || key.id == id else { return }
    (self.key, opening, isOpen) = (nil, nil, false)
  }

  func refused(session id: String?) {
    guard let key, key.id == id else { return }
    forget(session: id)
    isRefused = true
  }

  // MARK: Opening

  /// One look for the whole time that the app is open. While that look still signs, nothing is asked: the daemon may
  /// only have forgotten the session, as after a restore.
  /// Without `asks` it opens with that look or not at all.
  func open(_ owner: LockOwner, reason: String, asks: Bool = true) async -> Opened {
    if isOpen { return .yes }
    // A second tap waits for the same question.
    if let asking { return await asking.value }
    let closed = closings
    let task = Task { await ask(owner, reason, asks, since: closed) }
    asking = task
    defer { asking = nil }
    return await task.value
  }

  private func ask(
    _ owner: LockOwner, _ reason: String, _ asks: Bool, since closed: Int
  ) async -> Opened {
    guard closed == closings else { return .cancelled }
    if let look, (try? begin(with: look, owner)) != nil { return .yes }
    guard asks else { return .cancelled }
    hasAsked = true
    do {
      let look = try await owner.vault.look(owner.keys, reason: reason)
      // The phone was locked while it asked, and this look was for the time before that.
      guard closed == closings else {
        look.end()
        return .cancelled
      }
      self.look?.end()
      self.look = look
      try begin(with: look, owner)
      return .yes
    } catch let error as KeyVaultError {
      switch error {
      case .cancelled: return .cancelled
      case .notRecognised:
        unknownFaces += 1
        return .notRecognised
      default: return .impossible
      }
    } catch { return .impossible }
  }

  private struct SigningFailed: Error {}

  private func begin(with look: any KeptLook, _ owner: LockOwner) throws {
    let key = SessionKey()
    let body = OwnerUnlock(
      expiresAt: now().addingTimeInterval(Self.openingCounts).millis, epoch: owner.epoch,
      deviceId: owner.deviceId, nonce: Wire.nonce(), sessionId: key.id, sessionPub: key.publicKey)
    guard let signed = try? ApprovalGate.sign(body, with: look),
      let field = try? JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(signed))
    else { throw SigningFailed() }
    opening = Mutation(
      kind: .opening, route: Self.unlockRoute, body: ["opened": field], expiresAt: body.expiresAt)
    begin(key)
  }

  static let unlockRoute = "POST /lock/unlock"

  /// The PIN was right, and the daemon has the session already. Nothing can be signed with a PIN. False: the app was closed
  /// since the PIN was typed, when `closings` was this.
  func opened(byPin key: SessionKey, since closed: Int) -> Bool {
    guard closed == closings else { return false }
    begin(key)
    return true
  }

  private func begin(_ key: SessionKey) {
    self.key = key
    (isOpen, isRefused) = (true, false)
    touched()
  }

  func toldOfFaces() { unknownFaces = 0 }

  // MARK: Closing

  /// The owner did something. After so many minutes without that, the app closes by itself.
  func touched() {
    idling?.cancel()
    guard isOpen, let minutes = known?.idleMinutes else { return }
    idling = Task { [weak self, clock] in
      guard (try? await clock.sleep(for: .seconds(max(1, minutes) * 60))) != nil,
        !Task.isCancelled
      else { return }
      self?.close()
    }
  }

  /// The phone was locked or put away, or nobody has touched it for long.
  func close() {
    closings += 1
    drop()
  }

  /// The key goes, and the look with it. What was ordered before has its proof already.
  private func drop() {
    idling?.cancel()
    look?.end()
    (key, look, opening) = (nil, nil, nil)
    (isOpen, isRefused, hasAsked) = (false, false, false)
    pinQuestion?.answer(nil)
  }

  // MARK: Orders

  /// Proves an order by the id of its operation, the talk or the request that it is for, and its words. Nil while the app
  /// is closed.
  var prover: (@Sendable (String, String, JSONValue) throws -> JSONValue)? {
    guard isOpen, let key else { return nil }
    return { [now] op, thread, words in
      let proof = try key.proof(op: op, thread: thread, words: words, at: now().millis)
      return try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(proof))
    }
  }

  /// Once, for the outbox that sends it.
  func takeOpening() -> Mutation? {
    defer { opening = nil }
    return opening
  }

  var session: String? { key?.id }

  // MARK: The PIN

  /// Asks for the PIN in the place of the face. False: the owner put the question away.
  func askPin(on screen: PinPresenter, _ check: @escaping @MainActor (String) async -> PinTry) async
    -> Bool
  {
    guard screen.isVisible, !Task.isCancelled else { return false }
    pinQuestion?.putAway()
    let question = PinQuestion(check: check)
    return await withTaskCancellationHandler {
      await withCheckedContinuation { done in
        question.done = { [weak self] question, isOpen in
          if self?.pinQuestion === question { self?.pinQuestion = nil }
          if screen.question === question { screen.question = nil }
          done.resume(returning: isOpen)
        }
        pinQuestion = question
        screen.question = question
      }
    } onCancel: {
      Task { @MainActor in question.putAway() }
    }
  }
}

/// Only a screen that is showing can ask for a PIN. If it goes away, the caller gets a cancellation.
@MainActor @Observable
public final class PinPresenter {
  public fileprivate(set) var question: PinQuestion?
  private(set) var isVisible = false

  public init() {}

  public func appear() { isVisible = true }

  public func disappear() {
    isVisible = false
    question?.putAway()
  }
}

/// What came of one PIN.
public enum PinTry: Sendable, Equatable {
  case open
  /// So many tries are left.
  case wrong(left: Int?)
  case wait(until: Date?)
  /// Too many were wrong. The face or finger still opens the app, and then the PIN works again.
  case rests
  /// The Mac was not reached, and only it knows the PIN.
  case noLink
  case failed
}

/// The PIN is asked for in the middle of something, and that goes on with the answer.
@MainActor @Observable
public final class PinQuestion: Identifiable {
  public private(set) var last: PinTry?
  public private(set) var isChecking = false
  @ObservationIgnored private let check: @MainActor (String) async -> PinTry
  @ObservationIgnored fileprivate var done: (@MainActor (PinQuestion, Bool) -> Void)?

  public init(
    check: @escaping @MainActor (String) async -> PinTry,
    done: @escaping @MainActor (PinQuestion, Bool) -> Void = { _, _ in }
  ) {
    self.check = check
    self.done = done
  }

  public func type(_ pin: String) async {
    guard !isChecking, done != nil else { return }
    isChecking = true
    let said = await check(pin)
    isChecking = false
    last = said
    if said == .open { answer(true) }
  }

  public func putAway() { answer(nil) }

  func answer(_ isOpen: Bool?) {
    let done = done
    self.done = nil
    done?(self, isOpen == true)
  }
}

extension KnownLock {
  init(_ said: LockAnswer) {
    self.init(
      isOn: said.isOn, idleMinutes: said.idleMinutes, hasPin: said.hasPin, pinRests: said.pinRests)
  }
}
