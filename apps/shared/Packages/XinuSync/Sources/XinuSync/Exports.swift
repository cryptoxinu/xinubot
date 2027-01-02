import CryptoKit
import Foundation
import XinuProtocol
import XinuStore

/// The owner takes a space along (part 5 of L34). The Mac makes one sealed file, and only the device that signed gets it.
extension Workspace {
  /// What an export of the space would hold. The Mac looks through a copy of all it has, which takes a while.
  public func exportPreview(of space: Slug) async throws -> ExportPreview {
    try await read("/exports/preview?space=\(space)")
  }

  /// Those that this device asked for, the newest first.
  public func exports() async throws -> [ExportState] {
    let answer: ExportList = try await read("/exports")
    return answer.exports
  }

  /// The sealed file, under the name that the owner will see. Whoever asked removes it, with the folder it lies in.
  @concurrent nonisolated public func fetch(
    _ export: ExportState, named name: String
  ) async throws -> URL {
    guard let sha = export.sha256 else { throw DaemonError.unreadable }
    let url = try store.viewerPlace(named: name)
    do {
      let path = "/exports/\(export.id)/file"
      guard try await engine.fetch(path, to: BodyFile(url), isUnasked: false) == sha else {
        throw WorkspaceError.wrongBytes
      }
      return url
    } catch {
      try? FileManager.default.removeItem(at: url.deletingLastPathComponent())
      throw error
    }
  }

  /// The owner has the file, and it was read back. The Mac deletes its own.
  public func saved(_ export: ExportState, as sha: Sha256) async throws {
    try await now(
      Mutation(
        kind: .other, route: "POST /exports/\(export.id)/saved", body: ["sha256": .string(sha)]))
  }

  public func end(_ export: ExportState) async throws {
    try await now(Mutation(kind: .other, route: "DELETE /exports/\(export.id)"))
  }

  /// What a file holds by now, read a piece at a time: an export can be larger than the memory.
  @concurrent nonisolated public func digest(ofFileAt url: URL) async throws -> Sha256 {
    let isOpen = url.startAccessingSecurityScopedResource()
    defer { if isOpen { url.stopAccessingSecurityScopedResource() } }
    let file = try FileHandle(forReadingFrom: url)
    defer { try? file.close() }
    var hash = SHA256()
    let next = { try autoreleasepool { try file.read(upToCount: 1024 * 1024) } }
    while let piece = try next(), !piece.isEmpty { hash.update(data: piece) }
    return hash.finalize().map { String(format: "%02x", $0) }.joined()
  }
}

extension ErrorBody {
  /// Why the Mac makes no export now, or does not count one as saved.
  public enum ExportRefusal: String, Sendable {
    case running = "export_running"
    /// There is a new recovery key since the owner looked.
    case otherRecovery = "other_recovery"
    /// It came back from a backup, and the owner has not let it go on.
    case restore
    /// Something was purged meanwhile, so the file of before is made again without it.
    case notReady = "export_not_ready"
    case otherFile = "other_file"
  }

  public var exportRefusal: ExportRefusal? {
    guard code == .conflict, case .string(let reason)? = details?["reason"] else { return nil }
    return ExportRefusal(rawValue: reason)
  }
}
