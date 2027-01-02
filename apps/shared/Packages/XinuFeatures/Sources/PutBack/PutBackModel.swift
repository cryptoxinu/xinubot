import Observation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// What the last restore of the Mac changed, as the daemon tells it each time, and the way on.
@MainActor @Observable
final class PutBackModel {
  private(set) var restore: RestoreView?
  /// What this device knows was removed, and the Mac could not check.
  private(set) var unchecked: [ClientEntry] = []
  private(set) var isLoaded = false
  private(set) var isBusy = false
  /// Why the page has nothing to show, or why the last try did not go through.
  private(set) var problem: String?
  @ObservationIgnored private let stage: Stage

  init(stage: Stage) { self.stage = stage }

  var lost: Int? { restore.flatMap { stage.host.entriesLost(by: $0) } }

  func read() async {
    if !isLoaded { problem = nil }
    do {
      restore = try await stage.host.restore()
      unchecked = try await stage.host.openLedger()
      (isLoaded, problem) = (true, nil)
    } catch is CancellationError {} catch {
      if !isLoaded { problem = Words.problem(error) }
    }
  }

  /// Reads now and after each change of the link: also when the bots are paused or go on, here or from elsewhere. Both
  /// of these are live, so `isLive` alone would tell nothing of it.
  func follow() async {
    let host = stage.host
    for await _ in Observations({ host.link }) { await read() }
  }

  /// The Mac hears that this restore was read, and only then the owner signs that the bots may work. When they do not
  /// sign, the bots go on waiting, and the page can be opened again from "You".
  func goOn() async {
    guard let restore, restore.paused, !isBusy else { return }
    isBusy = true
    defer { isBusy = false }
    if !restore.seen {
      do {
        _ = try await stage.host.now(
          Mutation(
            kind: .other, route: "POST /restore/seen",
            body: ["restore": .integer(Int64(restore.id))]))
      } catch {
        // Another restore can have come in between. The owner reads that one first.
        await read()
        problem = Words.problem(error)
        return
      }
    }
    problem = nil
    stage.surface = nil
    await stage.perform(.sign(.owner(Self.resume)), card: nil)
  }

  /// Who signs, when and in which epoch is filled in at the signature.
  private static let resume = OwnerBody.resume(
    OwnerResume(expiresAt: 0, epoch: 0, deviceId: "", nonce: ""))
}
