import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuSigning
import XinuSync

/// The way of an export: what it holds, its key, the signature, and the file. The key is made here, stands on this page
/// alone and is kept nowhere: only the lock that belongs to it goes to the Mac.
@MainActor @Observable
final class ExportModel {
  enum Step: Equatable {
    case choosing
    /// The owner sees the key, and nothing is signed yet.
    case key
    case making(ExportState)
    case ready(ExportState)
    /// Saved, or it came to nothing.
    case over(ExportState)
  }

  var space: Slug { didSet { if space != oldValue { look = nil } } }
  private(set) var look: ExportPreview?
  private(set) var key: ExportKey?
  /// Why the page has nothing to show, or why the last try did not go through.
  private(set) var problem: String?
  private(set) var isBusy = false
  /// Fetched, and not yet where the owner wants it.
  private(set) var file: FetchedExport?

  private(set) var all: [ExportState]?
  /// The one that the owner watches here. It stays on the page when it is over.
  private var watched: ExportId?
  /// Those that were there before the signature. The next one is the one of the key.
  @ObservationIgnored private var before: Set<ExportId> = []
  private var isSigned = false
  /// Saved here, and the Mac does not know it yet.
  @ObservationIgnored private var untold: ExportState?

  @ObservationIgnored private let workspace: Workspace
  @ObservationIgnored private let stage: Stage
  @ObservationIgnored private let pause: Duration
  @ObservationIgnored private let room: @MainActor () -> Int64?

  /// `pause`: before the Mac is asked again for what takes it long. `room`: the bytes that are free on this device.
  init(
    workspace: Workspace, stage: Stage, space: Slug, pause: Duration = .seconds(1),
    room: @escaping @MainActor () -> Int64? = { ExportModel.free() }
  ) {
    self.workspace = workspace
    self.stage = stage
    self.space = space
    self.pause = pause
    self.room = room
  }

  var step: Step {
    if let open = all?.first(where: \.isOpen) {
      return open.state == .ready ? .ready(open) : .making(open)
    }
    if key != nil, !isSigned { return .key }
    if let watched, let over = all?.first(where: { $0.id == watched }) { return .over(over) }
    return .choosing
  }

  // MARK: Reading

  func read() async {
    do {
      let now = try await workspace.exports()
      if all == nil {
        problem = nil
        // It came to nothing while the page was closed, and nothing else has said so.
        if let newest = now.first, newest.cameToNothing, isRecent(newest) { watched = newest.id }
      }
      all = now
      if key != nil, !isSigned, let new = now.first(where: { !before.contains($0.id) }) {
        (watched, isSigned) = (new.id, true)
      }
      if let open = now.first(where: \.isOpen) { watched = open.id }
      if file?.sha != now.first(where: \.isOpen)?.sha256 { file = nil }
      if let untold { await tell(untold) }
    } catch is CancellationError {} catch {
      if all == nil { problem = Words.problem(error) }
    }
  }

  private func isRecent(_ export: ExportState) -> Bool {
    workspace.now().timeIntervalSince(Date(millis: export.at)) < 2 * 24 * 60 * 60
  }

  /// The Mac looks through all it has, so a large space takes longer than one request may. It keeps what it found for a
  /// minute, and the next question gets it.
  func lookAt() async {
    for _ in 0..<Self.looks {
      let asked = space
      do {
        let found = try await workspace.exportPreview(of: asked)
        if asked == space { (look, problem) = (found, nil) }
        return
      } catch is CancellationError { return } catch is TransportError where workspace.link.isLive {
        guard (try? await Task.sleep(for: pause)) != nil else { return }
      } catch {
        problem = Words.problem(error)
        return
      }
    }
    problem = "Your Mac needs long to look through this. Try again later."
  }
  private static let looks = 10

  // MARK: The key and the signature

  func makeKey() { (key, isSigned, problem) = (ExportKey(), false, nil) }

  /// Back to the choice. The key goes with it, and no export has it.
  func forgetKey() { if !isSigned { key = nil } }

  func sign() async {
    guard case .key = step, let key, let look, let all, !isBusy else { return }
    isBusy = true
    defer { isBusy = false }
    do {
      let locks = SignedExportLocks(key: try key.recipient, recovery: look.recovery)
      before = Set(all.map(\.id))
      let body = OwnerExport(
        expiresAt: 0, epoch: 0, deviceId: "", nonce: "", space: space, recipients: locks)
      await stage.perform(.sign(.owner(.export(body))), card: nil)
    } catch { problem = Words.problem(error) }
  }

  // MARK: The file

  /// The file is here twice for a moment, while the system hands it over.
  func fetch() async {
    guard case .ready(let export) = step, let sha = export.sha256, !isBusy else { return }
    if file?.sha == sha { return }
    let needs = 2 * Int64(export.size ?? 0) + Self.spare
    if let free = room(), free < needs {
      problem = ExportWords.noRoom(missing: needs - free)
      return
    }
    isBusy = true
    defer { isBusy = false }
    problem = nil
    do {
      let url = try await workspace.fetch(
        export, named: ExportWords.fileName(export.space, at: Date(millis: export.at)))
      file = FetchedExport(url: url, sha: sha)
    } catch is CancellationError {} catch {
      problem = Words.problem(error)
      await read()
    }
  }
  private static let spare: Int64 = 100_000_000

  /// The system has put it where the owner wants it. Only when it is there as a whole does the Mac delete its own.
  func moved(to url: URL) async {
    guard case .ready(let export) = step else { return }
    // It is not here any more, also when something is wrong with it there.
    file = nil
    isBusy = true
    defer { isBusy = false }
    problem = nil
    do {
      guard try await workspace.digest(ofFileAt: url) == export.sha256 else {
        problem = Words.export(.otherFile)
        return
      }
    } catch {
      problem = "The file could not be read where you put it. Save it once more."
      return
    }
    untold = export
    await tell(export)
    await read()
  }

  func notMoved(_ error: any Error) {
    // The system closed its sheet because the owner did.
    if (error as? CocoaError)?.code != .userCancelled {
      problem = "The file could not be put there. Try another place."
    }
  }

  private func tell(_ export: ExportState) async {
    guard let sha = export.sha256 else { return }
    do {
      try await workspace.saved(export, as: sha)
      (untold, problem) = (nil, nil)
    } catch  where error is TransportError || error is NoWord {
      // It is said again as soon as there is a way.
      problem = "The file is saved. Your Mac deletes its copy as soon as it can be reached."
    } catch {
      untold = nil
      problem = Words.problem(error)
    }
  }

  /// The owner does not want it any more.
  func end() async {
    guard let open = all?.first(where: \.isOpen), !isBusy else { return }
    isBusy = true
    defer { isBusy = false }
    do {
      try await workspace.end(open)
      startAgain()
    } catch { problem = Words.problem(error) }
    await read()
  }

  /// From the end of one to the next.
  func startAgain() {
    (key, isSigned, watched, file, problem) = (nil, false, nil, nil, nil)
  }

  /// The room for a file that is fetched. An iPhone clears for it what it can do without. A Mac says far more than it has
  /// when it is asked that way, and 0 on a volume beside the start volume, so there only what is free now counts.
  static func free(at place: URL = .temporaryDirectory) -> Int64? {
    #if os(macOS)
      let key = URLResourceKey.volumeAvailableCapacityKey
      return (try? place.resourceValues(forKeys: [key]))?.volumeAvailableCapacity.map(Int64.init)
    #else
      let key = URLResourceKey.volumeAvailableCapacityForImportantUsageKey
      return (try? place.resourceValues(forKeys: [key]))?.volumeAvailableCapacityForImportantUsage
    #endif
  }
}

/// The sealed file on this device, for as long as somebody holds it.
final class FetchedExport: Sendable {
  let url: URL
  let sha: Sha256

  init(url: URL, sha: Sha256) { (self.url, self.sha) = (url, sha) }
  deinit { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
}

extension ExportState {
  /// It is being made, or it waits here to be saved.
  var isOpen: Bool { state == .waiting || state == .making || state == .ready }
  /// And the owner did not end it.
  var cameToNothing: Bool { state == .failed || state == .stopped && why != .owner }
}
