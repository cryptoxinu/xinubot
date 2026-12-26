import Foundation
import Observation
import XinuCards

/// The files that the viewer of the system shows, in the order of the pictures. They are made for a tap and go when the
/// viewer closes.
@MainActor @Observable
final class PictureViewer {
  var opened: URL?
  private(set) var opening: Int?
  private var places: [Int: URL] = [:]
  @ObservationIgnored private var rest: Task<Void, Never>?

  var copies: [URL] { places.sorted { $0.key < $1.key }.map(\.value) }

  /// It opens with the picture that was tapped and with those that are on this device. The others come while it is open,
  /// and one that cannot be reached now is left out.
  func open(_ index: Int, of files: [ShownFile], from host: any StageHost) async throws {
    guard opening == nil, opened == nil else { return }
    opening = index
    defer { opening = nil }
    let tapped = try await Self.copy(files[index], try await host.blob(files[index].blob), host)
    places = [index: tapped]
    for other in files.indices where other != index {
      guard let data = await host.ownFile(files[other].blob) else { continue }
      places[other] = try? await Self.copy(files[other], data, host)
    }
    opened = tapped
    rest = Task {
      for other in files.indices where places[other] == nil {
        // Nobody has asked for this one, so a large one waits until it is tapped.
        guard let data = try? await host.unaskedBlob(files[other].blob),
          let url = try? await Self.copy(files[other], data, host)
        else { continue }
        guard !Task.isCancelled else { return Self.remove(url) }
        places[other] = url
      }
    }
  }

  func close() {
    rest?.cancel()
    places.values.forEach(Self.remove)
    places = [:]
  }

  private static func copy(
    _ file: ShownFile, _ data: Data, _ host: any StageHost
  ) async throws -> URL { try await host.viewerCopy(data, named: file.name) }

  private static func remove(_ url: URL) {
    try? FileManager.default.removeItem(at: url.deletingLastPathComponent())
  }
}
