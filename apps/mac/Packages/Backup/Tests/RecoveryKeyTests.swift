import Foundation
import HelperCore
import HelperTestSupport
import Testing

@testable import Backup
@testable import XinuSigning

@Suite("recovery-key") struct RecoveryKeyTests {
  struct Vectors: Decodable {
    struct Key: Decodable {
      let name, bytes, text, fingerprint, vaultPoint, exportPub: String
      let identity, mac: [String]
    }
    let keys: [Key]
  }
  static func vectors() throws -> [Vectors.Key] {
    try JSONDecoder().decode(Vectors.self, from: repoFile("proto/vectors/backup-v1.json")).keys
  }
  static func key(_ hex: String) -> RecoveryKey {
    let digits = Array(hex)
    return RecoveryKey(
      bytes: stride(from: 0, to: digits.count, by: 2).map {
        UInt8(String(digits[$0...$0 + 1]), radix: 16)!
      })!
  }

  @Test func itIsAsInTheSharedFile() throws {
    let all = try Self.vectors()
    #expect(all.count >= 2)
    for one in all {
      let key = Self.key(one.bytes)
      let derived = try key.derive()
      #expect(key.text == one.text, "\(one.name)")
      #expect(try RecoveryKey(typed: one.text) == key, "\(one.name)")
      #expect(derived.ageIdentity == one.identity.joined(), "\(one.name)")
      #expect(derived.macKey == one.mac.joined(), "\(one.name)")
      #expect(derived.fingerprint == one.fingerprint, "\(one.name)")
      #expect(derived.vaultPoint == one.vaultPoint, "\(one.name)")
      #expect(derived.exportPub == one.exportPub, "\(one.name)")
    }
  }

  @Test func itIsTakenAsPeopleType() throws {
    let key = Self.key(try Self.vectors()[0].bytes)
    let sloppy = key.text.lowercased().replacing("0", with: "o").replacing("1", with: "l")
      .replacing("-", with: "  ")
    #expect(try RecoveryKey(typed: "\n" + sloppy) == key)
    // As a camera reads the picture. The words before it keep a phone from searching the web for the key (BR-13).
    #expect(key.code == "xinu-recovery:\(key.text)")
    #expect(try RecoveryKey(typed: " \(key.code)\n") == key)
  }

  @Test func eachWrongLetterIsFound() throws {
    let key = RecoveryKey.make()
    let letters = Array(key.text)
    for (place, letter) in letters.enumerated() where letter != "-" {
      var other = letters
      other[place] = letter == "7" ? "8" : "7"
      #expect(throws: RecoveryKey.Fault.letters, "\(place)") {
        try RecoveryKey(typed: String(other))
      }
    }
    #expect(throws: RecoveryKey.Fault.length) {
      try RecoveryKey(typed: String(key.text.dropLast()))
    }
    #expect(throws: RecoveryKey.Fault.letters) {
      try RecoveryKey(typed: String(key.text.dropLast()) + "U")
    }
  }

  @Test func eachNewOneIsItsOwn() {
    let keys = (0..<50).map { _ in RecoveryKey.make().text }
    #expect(Set(keys).count == 50)
    #expect(
      keys.allSatisfy {
        $0.wholeMatch(of: /([0-9A-HJKMNP-TV-Z]{4}-){13}[0-9A-HJKMNP-TV-Z]{4}/) != nil
      })
  }

  @Test func neitherIsShownWhenItIsPrinted() throws {
    let key = RecoveryKey.make()
    let derived = try key.derive()
    var dumped = ""
    dump(key, to: &dumped)
    dump(derived, to: &dumped)
    dumped += "\(key) \(derived) \(String(reflecting: key)) \(String(reflecting: derived))"
    for secret in key.groups + [derived.ageIdentity, derived.macKey, "\(key.bytes)"] {
      #expect(!dumped.contains(secret))
    }
  }

  @MainActor @Test func whatIsTypedGoesByItself() async throws {
    let clock = TestClock()
    let form = KeyForm(clock: clock)
    form.typed = "0000"
    #expect(form.missing == 52)
    await until { clock.waits(KeyForm.life) }
    clock.advance(KeyForm.life)
    while !form.typed.isEmpty { await Task.yield() }

    let key = RecoveryKey.make()
    form.typed = key.text
    #expect(throws: RecoveryKey.Fault.other) { try form.take(under: "0123456789abcdef") }
    #expect(form.isComplete, "one letter can be mended")
    let own = try key.derive()
    #expect(try form.take(under: own.fingerprint) == own)
    #expect(form.typed.isEmpty)
  }
}
