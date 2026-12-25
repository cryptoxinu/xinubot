import AVFoundation
import Foundation
import UniformTypeIdentifiers

/// A film goes as it is, but for the place where it was taken (rule 4).
enum Film {
  /// Nil when the file is no film that the system knows. One that keeps its place against all says so.
  static func ready(
    _ file: PickedFile, lend: @Sendable (Data, String) async throws -> URL
  ) async -> Preparation.Ready? {
    guard let kind = kind(file.data),
      let place = try? await lend(file.data, "film.\(kind.preferredFilenameExtension ?? "mov")")
    else { return nil }
    let folder = place.deletingLastPathComponent()
    defer { try? FileManager.default.removeItem(at: folder) }
    let film = AVURLAsset(url: place)
    guard await tellsPlace(film) else { return Preparation.Ready(type: file.type) }
    var ready = Preparation.Ready(type: file.type, hasPlace: true)
    let plain = folder.appending(path: "plain").appendingPathExtension(for: kind)
    if let export = AVAssetExportSession(asset: film, presetName: AVAssetExportPresetPassthrough) {
      export.metadataItemFilter = .forSharing()
      if (try? await export.export(to: plain, as: AVFileType(kind.identifier))) != nil,
        await !tellsPlace(AVURLAsset(url: plain)), let data = try? Data(contentsOf: plain)
      {
        ready.copy = PickedFile(data: data, name: file.name, type: file.type)
      }
    }
    return ready
  }

  /// By its first bytes: a row of boxes, each with its length and its name.
  private static func kind(_ data: Data) -> UTType? {
    let start = [UInt8](data.prefix(12))
    guard start.count == 12 else { return nil }
    switch String(decoding: start[4..<8], as: UTF8.self) {
    case "ftyp":
      switch String(decoding: start[8..<12], as: UTF8.self) {
      case "qt  ": return .quickTimeMovie
      case "M4A ", "M4B ": return .mpeg4Audio
      default: return .mpeg4Movie
      }
    case "moov", "mdat", "wide", "free", "skip", "pnot": return .quickTimeMovie
    default: return nil
    }
  }

  /// Written once for the whole film or for one of its tracks, or again and again while the camera moved.
  private static func tellsPlace(_ film: AVURLAsset) async -> Bool {
    if namesPlace((try? await film.load(.metadata)) ?? []) { return true }
    for track in (try? await film.load(.tracks)) ?? [] {
      if namesPlace((try? await track.load(.metadata)) ?? []) { return true }
      guard track.mediaType == .metadata else { continue }
      for format in (try? await track.load(.formatDescriptions)) ?? [] {
        let names =
          CMMetadataFormatDescriptionGetIdentifiers(format) as? [String] ?? []
        if names.contains(where: { isPlace(AVMetadataIdentifier($0)) }) { return true }
      }
    }
    return false
  }

  private static func namesPlace(_ notes: [AVMetadataItem]) -> Bool {
    notes.contains { $0.identifier.map(isPlace) ?? false }
  }

  /// Each format has a name of its own for it: a location, `©xyz` or `loci`.
  private static func isPlace(_ identifier: AVMetadataIdentifier) -> Bool {
    let name = identifier.rawValue.removingPercentEncoding?.lowercased() ?? identifier.rawValue
    return ["location", "xyz", "loci", "gps"].contains(where: name.contains)
  }
}
