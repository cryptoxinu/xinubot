import Foundation
import XinuProtocol
import XinuSigning
import XinuStore

extension Workspace {
  /// A folder or an archive that the owner picked goes to the Mac as one file, and only there. The system packs a
  /// folder. Nothing in it is opened or changed, and no copy stays here.
  @concurrent nonisolated public func handOver(_ picked: URL) async throws -> Sha256 {
    let isOpen = picked.startAccessingSecurityScopedResource()
    defer { if isOpen { picked.stopAccessingSecurityScopedResource() } }
    var packedFile: Result<Data, any Error>?
    var refused: NSError?
    NSFileCoordinator().coordinate(readingItemAt: picked, options: .forUploading, error: &refused) {
      packed in
      packedFile = Result {
        let data = try Data(contentsOf: packed, options: .alwaysMapped)
        guard data.count <= Self.largestFile else { throw WorkspaceError.tooLarge }
        return data
      }
    }
    if let refused { throw refused }
    guard let data = try packedFile?.get() else { throw CocoaError(.fileReadUnknown) }
    let sha = sha256Hex(data)
    let daemon = try await engine.provenForFiles()
    let name = "import-\(UUID().uuidString)"
    do {
      try await daemon.upload(.memory(data), as: sha, name: name) { _ in }
    } catch {
      await daemon.transport.endUpload(name)
      throw error
    }
    await daemon.transport.endUpload(name)
    return sha
  }
}
