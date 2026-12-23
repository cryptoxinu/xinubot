import Foundation
import XinuProtocol

extension Store {
  /// A file by the digest of its bytes. It lies beside the database, under the same protection.
  public func file(_ sha: Sha256) -> Data? {
    guard let url = url(sha) else { return nil }
    return try? Data(contentsOf: url)
  }

  public func keepFile(_ data: Data, as sha: Sha256) throws {
    guard let url = url(sha) else { return }
    try data.write(to: url, options: .atomic)
  }

  func removeFile(_ sha: String) {
    if let url = url(sha) { try? FileManager.default.removeItem(at: url) }
  }

  /// Only a digest names a file, so no id from outside can reach another folder.
  private func url(_ sha: String) -> URL? {
    guard sha.utf8.count == 64, sha.allSatisfy(\.isHexDigit) else { return nil }
    return files?.appending(path: sha)
  }
}
