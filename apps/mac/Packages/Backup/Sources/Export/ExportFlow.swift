import Foundation
import HelperCore
import Observation
import XinuSigning

/// "Open an Export…": the file, its key, a place, and then plain files there.
@MainActor @Observable
public final class ExportFlow {
  enum Stage: Equatable {
    case start
    case key(URL)
    case opening
    case opened(ExportOpener.Opened)
  }

  private(set) var stage = Stage.start
  private(set) var fault: String?
  let key: KeyForm
  @ObservationIgnored private let opener: ExportOpener
  @ObservationIgnored private(set) var work: Task<Void, Never>?

  public init(opener: ExportOpener, clock: any HostClock) {
    self.opener = opener
    key = KeyForm(clock: clock)
  }

  func take(_ file: URL) { (stage, fault) = (.key(file), nil) }

  /// Whether what was typed is a key at all. The file says later whether it is its own.
  func isKey() -> Bool {
    do {
      _ = try PaperForm.read(key.typed, as: [.export, .recovery])
      fault = nil
    } catch {
      fault =
        error == .length ? "The key has 14 groups of four." : "A letter of the key is wrong."
    }
    return fault == nil
  }

  /// Into a new folder at that place, named as the file is.
  func open(in place: URL) {
    guard case .key(let file) = stage, isKey() else { return }
    let (opener, typed) = (opener, key.typed)
    let folder = Self.folder(for: file, in: place)
    stage = .opening
    work = Task { [weak self] in
      do {
        let opened = try await opener.open(file, into: folder, key: typed)
        self?.key.clear()
        self?.stage = .opened(opened)
      } catch {
        guard let self else { return }
        // The key stays, so that one that was not whole can be mended.
        stage = .key(file)
        fault = (error as? ExportOpener.Refused)?.words
      }
    }
  }

  func cancel() { work?.cancel() }

  /// The window is closed, and nobody waits for it any more.
  func leave() {
    work?.cancel()
    key.clear()
    (stage, fault) = (.start, nil)
  }

  nonisolated static func folder(
    for file: URL, in place: URL,
    isTaken: (URL) -> Bool = {
      FileManager.default.fileExists(atPath: $0.path(percentEncoded: false))
    }
  ) -> URL {
    var name = file.lastPathComponent
    for end in [".age", ".tar"] where name.lowercased().hasSuffix(end) {
      name.removeLast(end.count)
    }
    if name.isEmpty { name = "Xinu Export" }
    // The sealed file itself can have the name, when somebody gave it one without an ending.
    var (folder, number) = (place.appending(path: name), 2)
    while isTaken(folder) {
      folder = place.appending(path: "\(name) \(number)")
      number += 1
    }
    return folder
  }
}
