import Foundation
import Testing

@testable import XinuVaultBox

private struct Vectors: Decodable {
  struct File: Decodable {
    let name: String
    let passphrase: String
    /// Of 16 letters each, so that everybody sees that they are made up.
    let salt: String
    let fileKey: String
    let nonce: String
    let work: Int
    /// The plain text is this, so many times.
    let part: String
    let times: Int
    let file: String
  }
  let files: [File]
}

@Suite struct PassphraseFileTests {
  private func hex(_ text: String) -> Data {
    let digits = Array(text)
    return Data(
      stride(from: 0, to: digits.count, by: 2).compactMap {
        UInt8(String(digits[$0...($0 + 1)]), radix: 16)
      })
  }

  /// The first case of RFC 7914, section 12.
  @Test func theKeyIsThatOfTheStandard() throws {
    let made = try Scrypt.bytes(
      SecretBytes(copying: []), salt: Data(), work: 4, blocks: 1, count: 64)
    #expect(
      made
        == hex(
          "77d6576238657b203b19ca42c18a0497f16b4844e3074ae8dfdffa3fede21442"
            + "fcd0069ded0948f8326a753a0fc81f17e8d3e0fb2e0d3628cf35e20c38d18906"))
  }

  /// `export.opens_elsewhere`: these files are opened by the library of `age` in `daemon/test/vault-screens/export.test.ts`.
  @Test func theFileIsTheOneThatOtherProgramsOpen() throws {
    var root = URL(filePath: #filePath)
    for _ in 0..<7 { root.deleteLastPathComponent() }
    let url = root.appending(path: "proto/vectors/passphrase-file-v1.json")
    let vectors = try JSONDecoder().decode(Vectors.self, from: Data(contentsOf: url))
    #expect(vectors.files.count == 2)
    for v in vectors.files {
      let made = PassphraseFile(
        salt: Data(v.salt.utf8), fileKey: Data(v.fileKey.utf8), nonce: Data(v.nonce.utf8),
        work: v.work)
      let plain = Data(String(repeating: v.part, count: v.times).utf8)
      let file = try made.sealed(plain, with: SecretBytes(copying: v.passphrase.utf8))
      #expect(file.base64EncodedString() == v.file, "\(v.name)")
    }
  }

  @Test func twoFilesOfTheSameWordsDiffer() throws {
    let words = SecretBytes(copying: "correct horse".utf8)
    let files = try (0..<2).map { _ in
      try PassphraseFile(work: 4).sealed(Data("made-Up-9".utf8), with: words)
    }
    #expect(files[0] != files[1])
    // A last piece may be full, and none that is empty comes after it.
    let sizes = try [65_536, 65_537].map {
      try PassphraseFile(work: 4).sealed(Data(count: $0), with: words).count
    }
    #expect(sizes[1] - sizes[0] == 1 + 16)
    #expect(files.allSatisfy { $0.range(of: Data("made-Up-9".utf8)) == nil })
  }
}
