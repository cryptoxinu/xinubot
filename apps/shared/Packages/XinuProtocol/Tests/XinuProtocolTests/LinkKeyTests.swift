import Foundation
import Testing
import XinuSigning

private struct Case: Decodable {
  let name: String
  let code: String
  let linkPub: String
}

@Suite("link.vectors")
struct LinkKeyTests {
  /// The same file as the tests of the daemon read.
  @Test func aCodeGivesTheSameKeyHereAndAtTheHost() throws {
    let cases = try protoFile("vectors/link-v1.json", as: [Case].self)
    #expect(cases.count == 4)
    for one in cases {
      let code = try #require(bytes(ofBase64url: one.code))
      #expect(
        LinkKeys.publicKey(of: LinkKeys.secret(ofCode: code)) == one.linkPub, "\(one.name)")
    }
  }

  @Test func onlyItsOneFormIsAKey() throws {
    let key = try #require(LinkKeys.publicKey(of: LinkKeys.newSecret()))
    #expect(LinkKeys.isPublicKey(key))
    #expect(!LinkKeys.isPublicKey(key.uppercased() + "0"))
    #expect(!LinkKeys.isPublicKey(String(key.dropLast()) + "G"))
    #expect(LinkKeys.publicKey(of: Data(count: 31)) == nil)
  }
}
