import Foundation
import Testing
import XinuSigning

private struct Vectors: Decodable {
  struct Key: Decodable { let name, bytes, text, recipient, recoveryText: String }
  struct Typed: Decodable {
    let name, text: String
    let kind: String?
  }
  let keys: [Key]
  let typed: [Typed]
}

/// The same file as the tests of the daemon read.
@Suite("export.key") struct ExportKeyTests {
  private let vectors: Vectors

  init() throws { vectors = try protoFile("vectors/export-v1.json", as: Vectors.self) }

  private func bytes(_ hex: String) -> [UInt8] {
    let digits = Array(hex)
    return stride(from: 0, to: digits.count, by: 2).compactMap {
      UInt8(String(digits[$0...$0 + 1]), radix: 16)
    }
  }

  @Test func itsTextAndItsLockAreAsInTheSharedFile() throws {
    #expect(vectors.keys.count >= 4)
    for one in vectors.keys {
      let key = try #require(ExportKey(bytes: bytes(one.bytes)))
      #expect(key.text == one.text, "\(one.name)")
      #expect(try key.recipient == one.recipient, "\(one.name)")
      let recovery = PaperForm.groups(bytes(one.bytes), .recovery).joined(separator: "-")
      #expect(recovery == one.recoveryText)
    }
  }

  @Test func whatSomebodyTypesIsReadAsTheDaemonReadsIt() {
    #expect(vectors.typed.contains { $0.kind == nil } && vectors.typed.contains { $0.kind != nil })
    for one in vectors.typed {
      let read = try? PaperForm.read(one.text, as: [.export, .recovery])
      let kind = read.map { $0.1 == .export ? "export" : "recovery" }
      #expect(kind == one.kind, "\(one.name)")
    }
  }

  @Test func eachIsItsOwnAndNoneShowsItself() throws {
    let keys = (0..<50).map { _ in ExportKey() }
    #expect(Set(keys.map(\.text)).count == 50)
    let one = try #require(keys.first)
    var printed = ""
    dump(one, to: &printed)
    for text in ["\(one)", String(reflecting: one), printed] {
      #expect(!text.contains(one.groups[0]))
    }
  }
}
