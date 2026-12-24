import CryptoKit
import Foundation
import Testing
@testable import VaultKit

@Test("wrap.round_trip") func roundTrip() throws {
  let owner = P256.KeyAgreement.PrivateKey()
  let item = SymmetricKey(size: .bits256)
  let header = Header.sample(7)
  let wrap = try VaultWrap.wrap(item, to: owner.publicKey, header: header)
  #expect(try VaultWrap.open(wrap, with: owner, header: header) == item)

  var changed = [header, header, header, header, header]
  changed[0].item = "itm_8"
  changed[1].version += 1
  changed[2].space = "spc_other"
  changed[3].kind = "card"
  changed[4].fields = ["user", "pass", "word"]
  for other in changed {
    #expect(throws: (any Error).self) { try VaultWrap.open(wrap, with: owner, header: other) }
  }
  #expect(throws: (any Error).self) { try VaultWrap.open(wrap, with: P256.KeyAgreement.PrivateKey(), header: header) }
}

@Test("wrap.fresh_sender") func freshSender() throws {
  let owner = P256.KeyAgreement.PrivateKey().publicKey
  let item = SymmetricKey(size: .bits256)
  let two = try (0..<2).map { _ in try VaultWrap.wrap(item, to: owner, header: .sample(1)) }
  #expect(two[0].encapsulated != two[1].encapsulated)
}

@Test("header.no_two_alike") func headers() {
  var a = Header.sample(1), b = Header.sample(1)
  a.fields = ["ab", "c"]
  b.fields = ["a", "bc"]
  #expect(a.bytes != b.bytes)
}

@Test("specimen.read_from_its_own_lines", arguments: Specimen.all) func specimen(_ one: Specimen) {
  let (number, date) = Found(lines: one.lines).matches(one.looked)
  #expect(number && date)
}

@Test("specimen.changed_digit_is_refused") func changedDigit() {
  #expect(Found(lines: ["4111 1111 1111 1112"]).cardNumber == nil)
  #expect(Found(lines: ["L898902C46UTO7408122F1204159ZE184226B<<<<<10"]).passportNumber == nil)
}

/// What the system's reader made of the ICAO specimen: the state's letter O came back as a zero.
@Test("specimen.zero_for_a_letter") func zeroForLetter() {
  let found = Found(lines: ["L898902C36UT07408122F1204159ZE184226B<<<<<10"])
  #expect(found.passportNumber == "L898902C3" && found.passportExpires == "120415")
}
