import DaemonHost
import Foundation
import HelperCore
import MacCore
import Observation
import XinuProtocol

/// What the page "The Bot's Mac" shows and does (L60, rules 2 to 6 and 14). The checks are the daemon's, the signature is the
/// phone's, and making, setting back and deleting happen here, after the owner has shown who they are.
@MainActor @Observable
final class OwnMacModel {
  /// What the owner signs, and what the checks are about.
  struct Choice: Equatable {
    var space: String
    /// Kept ready with this much. Nil: it starts when it is needed.
    var memoryMb: Int?
  }

  struct Parts {
    var look: @MainActor (_ choice: Choice, _ isThere: Bool) async throws -> MacSeen
    var ask: @MainActor (_ space: String, _ memoryMb: Int?) async throws -> MacAsked.State
    /// Keeps a place free on this Mac while one is made. The daemon does it only for what is signed.
    var reserve: @MainActor (_ choice: Choice) async throws -> KeptPlace
    var start: @MainActor (_ space: String) async throws -> Void
    var shutDown: @MainActor () async throws -> Void
    /// The daemon looks anew.
    var changed: @MainActor () async throws -> Void
    var confirm: @MainActor (OwnerQuestion) async throws -> Bool
    /// Whose the Mac is that stands here.
    var space: @MainActor () async -> String?
    var image: @MainActor () async -> Void
    var make: @MainActor (_ space: String, _ kept: KeptPlace) async throws -> MakingEnd
    var making: @MainActor () async -> MakingView?
    var stopMaking: @MainActor () async -> Void
    var reset: @MainActor (_ copy: CopyName) async throws -> Void
    var delete: @MainActor () async throws -> Void
    var details: @MainActor () async -> MachineDetails? = { nil }
    var retry: @MainActor () async -> Void = {}
  }

  /// Making takes the smallest size, whatever is kept ready later. An image that needs more is not taken.
  nonisolated static let making = (memoryMb: 4096, cpus: 2)

  private(set) var seen: MacSeen?
  /// The choice that `seen` speaks of.
  private var seenFor: Choice?
  /// Whose Mac stands here. Nil: there is none.
  private(set) var there: String?
  private(set) var details: MachineDetails?
  private(set) var progress: MakingView?
  /// Something that was asked for is under way.
  private(set) var isBusy = false
  /// Why nothing is shown, or why the last wish did not come true.
  private(set) var trouble: String?

  /// Chosen on the page.
  var space = "personal"
  /// Nil: it starts when it is needed.
  var memoryMb: Int?
  /// The size that fits for good is taken once, before the owner has chosen.
  @ObservationIgnored private var hasProposed = false

  @ObservationIgnored private let parts: Parts

  init(_ parts: Parts) { self.parts = parts }

  var choice: Choice { Choice(space: there ?? space, memoryMb: memoryMb) }
  /// False from a change on the page until the daemon has looked at what is chosen now.
  var isCurrent: Bool { seenFor == choice }

  /// What is signed is what is chosen here.
  var isSigned: Bool {
    guard isCurrent, let seen else { return false }
    return !seen.asked && seen.ready == memoryMb && isFine(.licence) && isFine(.enabled)
  }
  var mayMake: Bool {
    details?.pending != true && there == nil && isCurrent && seen?.ok == true && !isBusy
      && progress == nil
  }
  enum Act: Equatable { case start, wake, shutDown }
  /// What can be done with the Mac that stands here, as it is now.
  var acts: [Act] {
    guard details?.damaged != true, there != nil, let seen else { return [] }
    switch seen.state {
    case .resting: return [.wake, .shutDown]
    case .awake, .starting: return [.shutDown]
    case .off, .failed: return [.start]
    default: return []
    }
  }
  /// The checks are about a start. One that rests has passed them, and the daemon says it when it cannot wake.
  func may(_ act: Act) -> Bool { !isBusy && (act != .start || seen?.ok == true) }

  /// This version makes none, whatever was signed.
  var isClosed: Bool {
    there == nil && seen?.checks.contains { $0.name == .version && !$0.ok } == true
  }
  private func isFine(_ check: MacCheckRow.Name) -> Bool {
    seen?.checks.first { $0.name == check }?.ok == true
  }

  /// While the page is open.
  func follow() async {
    while !Task.isCancelled {
      await look()
      // It starts a program that asks Apple, so only where one can be made.
      if mayLookForImage { await parts.image() }
      try? await Task.sleep(for: .seconds(progress == nil ? 3 : 1))
    }
  }

  var mayLookForImage: Bool {
    !isBusy && !isAway && progress == nil && there == nil && !isClosed
      && seen?.checks.contains { $0.name == .version && $0.ok } == true
  }

  func retryImage() async {
    guard mayLookForImage else { return }
    await wish { await self.parts.retry() }
  }

  func look() async {
    let now = await parts.making()
    // One is being made: the checks would only say that the place is taken.
    guard now == nil, !isMaking else {
      if let now { progress = now }
      return
    }
    progress = nil
    let there = await parts.space()
    let wanted = Choice(space: there ?? space, memoryMb: memoryMb)
    do {
      var seen = try await parts.look(wanted, there != nil)
      var lookedAt = wanted
      if !hasProposed {
        hasProposed = true
        memoryMb = seen.ready ?? seen.proposes
        lookedAt.memoryMb = memoryMb
        if lookedAt != wanted { seen = try await parts.look(lookedAt, there != nil) }
      }
      details = await parts.details()
      if self.there != there { self.there = there }
      if self.seen != seen { self.seen = seen }
      if seenFor != lookedAt { seenFor = lookedAt }
      if !isBusy && isAway { trouble = nil }
      isAway = false
    } catch {
      isAway = true
      trouble = Self.words(error)
    }
  }
  @ObservationIgnored private var isAway = false
  /// From the first moment of a making to its last, also while nothing of it runs yet.
  @ObservationIgnored private var isMaking = false

  /// Puts the choice on the owner's phone.
  func ask() async {
    await wish {
      let wanted = self.choice
      switch try await self.parts.ask(wanted.space, wanted.memoryMb) {
      case .declined:
        self.trouble =
          "You said no to this on your phone today. Choose something else, or change it in the settings on the phone."
      default: break
      }
    }
  }

  func make() async {
    // The page may change while the owner shows who they are.
    let wanted = choice
    await wish {
      guard try await self.parts.confirm(.makeMac) else { return }
      let kept = try await self.parts.reserve(wanted)
      self.isMaking = true
      self.progress = MakingView(step: .image)
      defer {
        self.isMaking = false
        self.progress = nil
      }
      let end: MakingEnd
      do {
        end = try await self.parts.make(wanted.space, kept)
      } catch {
        let preparation = error
        try await self.parts.changed()
        throw preparation
      }
      if case .not(let fault) = end { self.trouble = Self.words(fault) }
      try await self.parts.changed()
    }
  }
  func stopMaking() async { await parts.stopMaking() }

  func act(_ act: Act) async {
    switch act {
    // Somebody who asks for it wakes it, too.
    case .start, .wake: await start()
    case .shutDown: await shutDown()
    }
  }
  private func start() async {
    await wish { if let space = self.there { try await self.parts.start(space) } }
  }
  private func shutDown() async { await wish { try await self.parts.shutDown() } }

  func reset(to copy: CopyName = .setup) async {
    await wish {
      guard try await self.parts.confirm(copy == .setup ? .resetMac : .rewindMac) else { return }
      try await self.parts.reset(copy)
      try await self.parts.changed()
    }
  }
  func delete() async {
    await wish {
      guard try await self.parts.confirm(.deleteMac) else { return }
      try await self.parts.delete()
      try await self.parts.changed()
    }
  }

  private func wish(_ work: @MainActor () async throws -> Void) async {
    guard !isBusy else { return }
    isBusy = true
    trouble = nil
    do { try await work() } catch is CancellationError {} catch { trouble = Self.words(error) }
    let said = trouble
    await look()
    if let said { trouble = said }
    isBusy = false
  }

  static func words(_ error: any Error) -> String {
    guard let failure = error as? HelperFailure else { return "That did not work." }
    return failure.message.prefix(1).uppercased() + failure.message.dropFirst() + "."
  }

  static func words(_ fault: MakingFault) -> String {
    switch fault {
    case .noImage:
      "Apple did not name a macOS that this Mac can run in a Mac of its own. Try again later."
    case .refused:
      "This Mac cannot run the macOS that Apple offers for a Mac of the bot. Update this Mac first."
    case .download:
      "macOS could not be loaded from Apple. Check the internet of this Mac and try again."
    case .install: "macOS could not be installed. Nothing of it was kept."
    case .start: "The new Mac did not start. Nothing of it was kept."
    case .closed: "It was stopped before it was done. Nothing of it was kept."
    case .shutDown:
      "The new Mac did not shut down after its setup. Nothing of it was kept, so try again."
    case .files: "Its files could not be written. Nothing of it was kept."
    case .full:
      "The disk of this Mac is almost full. Nothing of it was kept. Make room on the disk and try again."
    case .larger:
      "The macOS that Apple offers needs more than this version of Xinu Bot gives. Update Xinu Bot first."
    case .late: "It took far too long and was stopped. Nothing of it was kept, so try again."
    }
  }
}

extension OwnMacModel.Parts {
  @MainActor
  init(core: HostCore, service: HelperService, machine: MachineKeeper) {
    self.init(
      look: { choice, isThere in
        try await core.daemon().call(
          .daemonMacLook,
          MacLookParams(
            space: choice.space, op: isThere ? .start : .create, memoryMb: choice.memoryMb))
      },
      ask: { space, memoryMb in
        let answer: MacAsked = try await core.daemon().call(
          .daemonMacAsk, MacAskParams(space: space, memoryMb: memoryMb))
        return answer.state
      },
      reserve: { choice in
        // The place belongs to the daemon that is there now. Another one knows nothing of it.
        guard let daemon = machine.daemon else {
          throw HelperFailure(.conflict, "Xinu Bot is ending")
        }
        let kept: VmAttempt = try await core.daemon().call(
          .daemonMacMake, MacAskParams(space: choice.space, memoryMb: choice.memoryMb))
        return KeptPlace(attempt: kept.attempt, daemon: daemon)
      },
      start: { space in
        let _: VmAttempt = try await core.daemon().call(
          .daemonMacStart, VmSpaceParams(space: space))
      },
      shutDown: {
        let _: Done = try await core.daemon().call(.daemonMacStop, MacStopParams(force: false))
      },
      changed: { let _: Done = try await core.daemon().call(.daemonMacChanged, Nothing()) },
      confirm: { try await service.confirm($0) }, space: { await machine.space },
      image: { await machine.lookForImage() },
      make: { space, kept in
        let size = OwnMacModel.making
        do {
          return try await machine.make(
            space: space, in: kept, memoryMb: size.memoryMb, cpus: size.cpus)
        } catch {
          await machine.releaseUnused(kept)
          throw error
        }
      },
      making: { await machine.making }, stopMaking: { await machine.stopMaking() },
      reset: { try await machine.goBack(to: $0) }, delete: { try await machine.delete() },
      details: { await machine.details }, retry: { await machine.lookForImage(retry: true) })
  }
}
