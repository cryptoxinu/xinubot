import CryptoKit
import Foundation

/// The files of the daemon inside the app, with a list of their digests that the signature of the app seals.
public struct DaemonFiles: Sendable {
  public static let manifestName = "manifest.json"
  static let runtimeName = "xinud"
  static let scriptName = "xinud.mjs"

  struct Manifest: Codable, Equatable {
    /// SHA-256 in hex, by path below the folder.
    var files: [String: String]
  }

  public let folder: URL
  public init(folder: URL) { self.folder = folder }

  public var runtime: String {
    folder.appending(path: Self.runtimeName).path(percentEncoded: false)
  }
  /// Opens an export of the owner. The daemon has no part in it.
  public var opener: String {
    folder.appending(path: "export-opener.mjs").path(percentEncoded: false)
  }
  public var script: String { folder.appending(path: Self.scriptName).path(percentEncoded: false) }

  /// Every file is there with its digest, there is no other one, and none is a link.
  public func areIntact() -> Bool {
    guard let data = try? Data(contentsOf: folder.appending(path: Self.manifestName)),
      let manifest = try? JSONDecoder().decode(Manifest.self, from: data),
      manifest.files[Self.runtimeName] != nil, manifest.files[Self.scriptName] != nil,
      let found = try? paths(), Set(found) == Set(manifest.files.keys)
    else { return false }
    return manifest.files.allSatisfy { path, digest in
      Self.digest(of: folder.appending(path: path)) == digest
    }
  }

  private struct NotAFile: Error {}

  private func paths() throws -> [String] {
    let manager = FileManager.default
    let root = folder.path(percentEncoded: false)
    return try manager.subpathsOfDirectory(atPath: root).filter { path in
      let type =
        try manager.attributesOfItem(atPath: root + "/" + path)[.type] as? FileAttributeType
      switch type {
      case .typeDirectory: return false
      case .typeRegular: return path != Self.manifestName
      default: throw NotAFile()
      }
    }
  }

  static func digest(of file: URL) -> String? {
    guard let handle = try? FileHandle(forReadingFrom: file) else { return nil }
    defer { try? handle.close() }
    var hash = SHA256()
    do {
      while let part = try handle.read(upToCount: 1 << 20), !part.isEmpty {
        hash.update(data: part)
      }
    } catch { return nil }
    return hash.finalize().map { String(format: "%02x", $0) }.joined()
  }
}
