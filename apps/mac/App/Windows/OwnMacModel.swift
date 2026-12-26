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
  struct Parts {
    var look: @MainActor (_ space: String, _ isThere: Bool) async throws -> MacSeen
    var ask: @MainActor (_ space: String, _ memoryMb: Int?) async throws -> MacAsked.State
    /// Keeps a place free on this Mac while one is made, and gives its number.
    var reserve: @MainActor (_ space: String) async throws -> Int
    var start: @MainActor (_ space: String) async throws -> Void
    var shutDown: @MainActor () async throws -> Void
    /// The daemon looks anew.
    var changed: @MainActor () async throws -> Void
    var confirm: @MainActor (OwnerQuestion) async throws -> Bool
    /// Whose the Mac is that stands here.
    var space: @MainActor () async -> String?
    var image: @MainActor () async -> Void
    var make: @MainActor (_ space: String, _ attempt: Int) async throws -> MakingEnd
    var making: @MainActor () async -> MakingView?
    var stopMaking: @MainActor () async -> Void
    var reset: @MainActor () async throws -> Void
    var delete: @MainActor () async throws -> Void
  }

  /// Making takes the smallest size, whatever is kept ready later. xinu-vm takes more when Apple's image needs more.
  nonisolated static let making = (memoryMb: 4096, cpus: 2)

  private(set) var seen: MacSeen?
  /// Whose Mac stands here. Nil: there is none.
  private(set) var there: String?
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

  /// What is signed is what is chosen here.
  var isSigned: Bool {
    guard let seen else { return false }
    return !seen.asked && seen.ready == memoryMb && isFine("licence")
  }
  var mayMake: Bool { there == nil && seen?.ok == true && !isBusy && progress == nil }
  func isFine(_ check: String) -> Bool {
    seen?.checks.first { $0.name.rawValue == check }?.ok == true
  }

  /// While the page is open.
  func follow() async {
    await parts.image()
    while !Task.isCancelled {
      await look()
      try? await Task.sleep(for: .seconds(progress == nil ? 3 : 1))
    }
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
    do {
      let seen = try await parts.look(there ?? space, there != nil)
      if self.there != there { self.there = there }
      if self.seen != seen { self.seen = seen }
      if !hasProposed {
        hasProposed = true
        memoryMb = seen.ready ?? seen.proposes
      }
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
      switch try await self.parts.ask(self.there ?? self.space, self.memoryMb) {
      case .declined:
        self.trouble =
          "You said no to this on your phone today. Choose something else, or change it in the settings on the phone."
      default: break
      }
    }
  }

  func make() async {
    await wish {
      guard try await self.parts.confirm(.makeMac) else { return }
      let attempt = try await self.parts.reserve(self.space)
      self.isMaking = true
      self.progress = MakingView(step: .image)
      defer {
        self.isMaking = false
        self.progress = nil
      }
      let end = try await self.parts.make(self.space, attempt)
      if case .not(let fault) = end { self.trouble = Self.words(fault) }
      try await self.parts.changed()
    }
  }
  func stopMaking() async { await parts.stopMaking() }

  func start() async {
    await wish { if let space = self.there { try await self.parts.start(space) } }
  }
  func shutDown() async { await wish { try await self.parts.shutDown() } }

  func reset() async {
    await wish {
      guard try await self.parts.confirm(.resetMac) else { return }
      try await self.parts.reset()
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
    case .newer:
      "The macOS that Apple offers is newer than the one on this Mac. Update this Mac first."
    case .download:
      "macOS could not be loaded from Apple. Check the internet of this Mac and try again."
    case .install: "macOS could not be installed. Nothing of it was kept."
    case .start: "The new Mac did not start. Nothing of it was kept."
    case .closed: "It was stopped before it was done. Nothing of it was kept."
    case .shutDown:
      "The new Mac did not shut down after its setup. Nothing of it was kept, so try again."
    case .files: "Its files could not be written."
    }
  }
}

extension OwnMacModel.Parts {
  @MainActor
  init(core: HostCore, service: HelperService, machine: MachineKeeper) {
    self.init(
      look: { space, isThere in
        try await core.daemon().call(
          .daemonMacLook, MacLookParams(space: space, op: isThere ? .start : .create))
      },
      ask: { space, memoryMb in
        let answer: MacAsked = try await core.daemon().call(
          .daemonMacAsk, MacAskParams(space: space, memoryMb: memoryMb))
        return answer.state
      },
      reserve: { space in
        let kept: VmAttempt = try await core.daemon().call(
          .daemonMacMake, VmSpaceParams(space: space))
        return kept.attempt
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
      make: { space, attempt in
        let size = OwnMacModel.making
        return try await machine.make(
          space: space, attempt: attempt, memoryMb: size.memoryMb, cpus: size.cpus)
      },
      making: { await machine.making }, stopMaking: { await machine.stopMaking() },
      reset: { try await machine.goBack() }, delete: { try await machine.delete() })
  }
}
