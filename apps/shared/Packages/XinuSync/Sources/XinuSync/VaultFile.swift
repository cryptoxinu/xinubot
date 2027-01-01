import CryptoKit
import Foundation
import XinuProtocol
import XinuSigning

/// A file of an item (R-728). Its bytes lie on the Mac closed, among the other files, and what opens them stands in the
/// field `file` of the item. So whoever may open the item may open the file, and nobody else.
public struct VaultFile: Codable, Sendable, Equatable {
  /// The name of that field.
  public static let field = "file"
  static let sealedType = "application/vnd.xinu.sealed"
  /// So much longer the closed bytes are: the nonce and the tag.
  static let added = 12 + 16
  /// Goes into the seal, so the bytes open as a file of the vault and as nothing else (`sealed-file.ts`).
  private static let bound = Data("xinu.vault.file.1".utf8)

  let v: Int
  let blob: Sha256
  let key: String
  public let name: String
  public let type: String
  public let size: Int

  /// Nil: the text is of no file.
  init?(_ text: String) {
    guard let its = try? JSONDecoder().decode(Self.self, from: Data(text.utf8)), its.v == 1,
      its.blob.wholeMatch(of: /[a-f0-9]{64}/) != nil, bytes(ofBase64url: its.key)?.count == 32
    else { return nil }
    self = its
  }

  /// Checks the digest too: what came can be another file, or a damaged one.
  func opened(_ sealed: Data) throws -> Data {
    guard sha256Hex(sealed) == blob, let key = bytes(ofBase64url: key),
      let box = try? AES.GCM.SealedBox(combined: sealed),
      let data = try? AES.GCM.open(box, using: SymmetricKey(data: key), authenticating: Self.bound)
    else { throw VaultProblem.broken }
    return data
  }

  /// Closed with a key that is made for this file alone.
  static func seal(_ its: VaultOriginal) throws -> (given: VaultGivenFile, sealed: Data) {
    let key = SymmetricKey(size: .bits256)
    guard let sealed = try AES.GCM.seal(its.data, using: key, authenticating: bound).combined else {
      throw VaultProblem.broken
    }
    let given = VaultGivenFile(
      blob: sha256Hex(sealed), key: key.withUnsafeBytes { base64url(Data($0)) }, name: its.name,
      mediaType: its.type, size: its.data.count)
    return (given, sealed)
  }
}

/// A scan or a paper as it was picked.
public struct VaultOriginal: Sendable, Equatable {
  public let data: Data
  public let name: String
  public let type: String

  public init(data: Data, name: String, type: String) {
    (self.data, self.name, self.type) = (data, name, type)
  }
}

extension ShownItem {
  /// The file of the item, which still has to be brought.
  public var file: VaultFile? { text(VaultFile.field).flatMap(VaultFile.init) }
}

extension VaultDesk {
  /// Brings the closed bytes and opens them here, in memory alone.
  public func data(of file: VaultFile) async throws -> Data {
    guard let workspace else { throw VaultProblem.needsLink }
    let sealed: Data
    do { sealed = try await workspace.blob(file.blob) } catch { throw Self.problem(error) }
    return try await Task.detached { try file.opened(sealed) }.value
  }

  /// Closes it here and brings it up. Without an item that names it, the Mac forgets it within a day.
  func bring(_ original: VaultOriginal) async throws -> VaultGivenFile {
    guard original.data.count + VaultFile.added <= Workspace.largestFile else {
      throw WorkspaceError.tooLarge
    }
    let (given, sealed) = try await Task.detached { try VaultFile.seal(original) }.value
    do {
      let answer = try await engine.provenForFiles().send(
        "POST", "/blobs", sealed, type: VaultFile.sealedType)
      let up = try JSONDecoder().decode(BlobAnswer.self, from: answer)
      guard up.sha256 == given.blob, up.size == sealed.count else {
        throw WorkspaceError.wrongBytes
      }
    } catch { throw Self.problem(error) }
    return given
  }
}
