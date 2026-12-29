import Compression
import Foundation
import Testing
import XinuProtocol

@testable import XinuFeatures

/// L84a, rules 8 to 15: the export of another password manager. Every name and value here is made up.
@Suite struct LoginsFileTests {
  private func values(_ item: BroughtItem) -> [String: String] {
    Dictionary(uniqueKeysWithValues: item.fields.map { ($0.name, $0.value) })
  }
  private func read(_ text: String) throws -> LoginsFile.Contents {
    try LoginsFile.read(Data(text.utf8))
  }

  @Test func itIsOffUntilItsTrial() { #expect(!LoginsFile.isOn) }

  /// The first line of each manager, with one login in it.
  @Test(arguments: [
    "name,url,username,password,note\nShop,https://shop.example/in,robin,p-1,",
    "url,username,password,httpRealm,formActionOrigin,guid,timeCreated,timeLastUsed,timePasswordChanged\nhttps://shop.example,robin,p-1,,https://shop.example,{1},1,2,3",
    "url,username,password,totp,extra,name,grouping,fav\nhttp://shop.example,robin,p-1,,,Shop,Home,0",
    "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\nHome,1,login,Shop,,,0,\"shop.example,https://b.example\",robin,p-1,",
    "username,username2,username3,title,password,note,url,category,otpSecret\nrobin,,,Shop,p-1,,https://shop.example,,",
    "type,name,url,email,username,password,note,totp,createTime,modifyTime,vault\nlogin,Shop,https://shop.example/,robin,,p-1,,,1,2,Personal",
    "\u{FEFF}\"Group\";\"Title\";\"Username\";\"Password\";\"URL\";\"Notes\"\r\n\"Root\";\"Shop\";\"robin\";\"p-1\";\"https://shop.example\";\"\"\r\n",
    "Title,Url,Username,Password,OTPAuth,Favorite,Archived,Tags,Notes\nShop,https://shop.example,robin,p-1,,false,false,,",
  ])
  func eachManagersListIsRead(_ text: String) throws {
    let its = try read(text)
    let item = try #require(its.items.first)
    #expect(its.items.count == 1 && its.leftOut == 0)
    #expect(item.kind == .login && item.site == "https://shop.example" && item.note == nil)
    #expect(values(item) == ["user": "robin", "password": "p-1"])
  }

  @Test func aCellInQuotesHoldsAnything() throws {
    let its = try read(
      "name,url,username,password,note\r\nShop,,robin,\"a,\"\"b\"\"\nc \",\"first\r\nsecond\"\r\n\r\nClub,,x,  p ,\n"
    )
    #expect(its.items.map(\.title) == ["Shop", "Club"])
    #expect(its.items[0].fields.last?.value == "a,\"b\"\nc ")
    #expect(its.items[0].note == "first\r\nsecond")
    #expect(its.items[1].fields.last?.value == "  p ", "a password is taken as it is")
  }

  /// What has no field of its own becomes a note, so that the file can go.
  @Test func nothingIsLostWithTheFile() throws {
    let its = try read(
      "url,username,password,totp,extra,name,grouping,fav,Branch\n"
        + "http://sn,,,,The code of the shed is 4711,Shed,,0,\n"
        + "https://bank.example,robin,p-2,GEZDGNBV,Call first,Bank,,0,Lakeside\n"
        + "https://empty.example,robin,,,,Empty,,0,\n")
    #expect(its.items.map(\.kind) == [.note, .login])
    #expect(values(its.items[0]) == ["text": "The code of the shed is 4711"])
    #expect(values(its.items[1])["seed"] == "GEZDGNBV")
    #expect(its.items[1].note == "Call first\nBranch: Lakeside")
    #expect(its.leftOut == 1, "an entry without a password holds nothing to keep")
  }

  @Test func anExportOfPasswordsIsRefusedByItsHeader() {
    #expect(throws: LoginsFile.Refusal.fromPasswords) {
      try read("Title,URL,Username,Password,Notes,OTPAuth\nShop,https://shop.example,robin,p-1,,")
    }
  }

  @Test(arguments: [
    "", "one,two\n1,2", "just some words", "{\"some\": 1}", "{ broken", "PK",
    // It was cut off in the middle of a cell, so the rest would be one password.
    "name,url,username,password\nShop,https://shop.example,robin,\"p-1\nClub,,x,y",
  ])
  func whatIsNoListIsNamedSo(_ text: String) {
    #expect(throws: LoginsFile.Refusal.unknown) { try read(text) }
  }

  /// In a wrong alphabet a password would be another one, so it is not guessed.
  @Test func anotherAlphabetIsNotGuessed() throws {
    let text = "name,url,username,password\nShop,,robin,gr\u{FC}n"
    let old = try #require(text.data(using: .isoLatin1))
    #expect(throws: LoginsFile.Refusal.unknown) { try LoginsFile.read(old) }
    let wide = try #require(text.data(using: .utf16))
    #expect(try LoginsFile.read(wide).items.first?.fields.last?.value == "gr\u{FC}n")
  }

  private static let bitwarden = """
    {"encrypted": false, "folders": [], "items": [
      {"type": 1, "name": "Shop", "notes": null, "fields": [{"name": "Customer", "value": "77", "type": 0}],
       "login": {"uris": [{"match": null, "uri": "https://shop.example/in"}], "username": "robin",
                 "password": "p-1", "totp": "GEZDGNBV", "fido2Credentials": [{"credentialId": "x"}]}},
      {"type": 2, "name": "Shed", "notes": "4711", "secureNote": {"type": 0}},
      {"type": 3, "name": "Visa", "notes": null, "card": {"cardholderName": "Robin Example", "brand": "Visa",
       "number": "4111111111111111", "expMonth": "4", "expYear": "2031", "code": "123"}},
      {"type": 4, "name": "Robin", "identity": {"firstName": "Robin", "passportNumber": "PASSPORT-EXAMPLE"}}
    ]}
    """

  @Test func theJSONOfBitwardenIsRead() throws {
    let its = try read(Self.bitwarden)
    #expect(its.items.map(\.kind) == [.login, .note, .card, .note])
    #expect(values(its.items[0]) == ["user": "robin", "password": "p-1", "seed": "GEZDGNBV"])
    #expect(its.items[0].note == "Customer: 77")
    #expect(values(its.items[1]) == ["text": "4711"])
    #expect(
      values(its.items[2]) == ["number": "4111111111111111", "expiry": "04/31", "code": "123"])
    #expect(its.items[2].note == "Name on the card: Robin Example")
    #expect(
      values(its.items[3]) == ["text": "First name: Robin\nPassport number: PASSPORT-EXAMPLE"])
    #expect(its.leftOut == 1, "the passkey")
  }

  @Test func aLockedExportSaysThatItIsLocked() {
    #expect(throws: LoginsFile.Refusal.locked) {
      try read("{\"encrypted\": true, \"passwordProtected\": true, \"data\": \"2.x\"}")
    }
  }

  private static let onePassword = """
    {"accounts": [{"attrs": {}, "vaults": [{"attrs": {"name": "Personal"}, "items": [
      {"categoryUuid": "001", "state": "active",
       "overview": {"title": "Shop", "url": "https://shop.example/in", "urls": [{"label": "", "url": "https://shop.example/in"}]},
       "details": {"loginFields": [
           {"value": "robin", "name": "user", "fieldType": "T", "designation": "username"},
           {"value": "p-1", "name": "password", "fieldType": "P", "designation": "password"},
           {"value": "on", "name": "remember", "fieldType": "C"}],
         "notesPlain": "", "sections": [{"title": "", "fields": [
           {"title": "code", "id": "TOTP_1", "value": {"totp": "otpauth://totp/x?secret=GEZDGNBV"}},
           {"title": "PIN", "id": "A1", "value": {"concealed": "4711"}},
           {"title": "since", "id": "A2", "value": {"date": 1614297600}}]}]}},
      {"categoryUuid": "002", "overview": {"title": "Visa"}, "details": {"sections": [{"fields": [
           {"title": "cardholder name", "id": "cardholder", "value": {"string": "Robin Example"}},
           {"title": "number", "id": "ccnum", "value": {"creditCardNumber": "4111111111111111"}},
           {"title": "verification number", "id": "cvv", "value": {"concealed": "123"}},
           {"title": "expiry date", "id": "expiry", "value": {"monthYear": 203104}},
           {"title": "PIN", "id": "pin", "value": {"concealed": "9876"}}]}]}},
      {"categoryUuid": "005", "overview": {"title": "Router"}, "details": {"password": "p-3"}},
      {"categoryUuid": "006", "overview": {"title": "Lease"}, "details": {"documentAttributes": {"fileName": "a.pdf"}}}
    ]}]}]}
    """

  @Test(arguments: [true, false]) func theArchiveOf1PasswordIsRead(isPacked: Bool) throws {
    let zip = Self.zip(
      [("export.attributes", "{}"), ("export.data", Self.onePassword)], isPacked: isPacked)
    let its = try LoginsFile.read(zip)
    #expect(its.items.map(\.title) == ["Shop", "Visa", "Router"])
    #expect(
      values(its.items[0]) == [
        "user": "robin", "password": "p-1", "seed": "otpauth://totp/x?secret=GEZDGNBV",
      ])
    #expect(its.items[0].note == "PIN: 4711\nsince: 2021-02-26")
    #expect(
      values(its.items[1]) == [
        "number": "4111111111111111", "expiry": "04/31", "code": "123", "pin": "9876",
      ])
    #expect(its.items[1].note == "cardholder name: Robin Example")
    #expect(values(its.items[2]) == ["password": "p-3"])
    #expect(its.leftOut == 1, "the document")
  }

  /// An archive that is damaged, or that says it holds more than any list does, is not unpacked.
  @Test func aBrokenArchiveIsRefused() {
    let zip = Self.zip([("export.data", Self.onePassword)], isPacked: true)
    for count in stride(from: 4, to: zip.count, by: 37) {
      #expect(throws: LoginsFile.Refusal.unknown) { try LoginsFile.read(zip.prefix(count)) }
    }
    var huge = zip
    let list = zip.range(of: Data([0x50, 0x4B, 1, 2]))!.lowerBound
    huge.replaceSubrange((list + 24)..<(list + 28), with: [0xFF, 0xFF, 0xFF, 0x7F])
    #expect(throws: LoginsFile.Refusal.unknown) { try LoginsFile.read(huge) }
    #expect(throws: LoginsFile.Refusal.unknown) {
      try LoginsFile.read(Self.zip([("notes.txt", "x")], isPacked: false))
    }
  }

  private static func zip(_ files: [(String, String)], isPacked: Bool) -> Data {
    func little(_ number: Int, _ count: Int) -> Data {
      Data((0..<count).map { UInt8(truncatingIfNeeded: number >> (8 * $0)) })
    }
    var (out, list) = (Data(), Data())
    for (name, text) in files {
      let plain = Array(text.utf8)
      let packed = [UInt8](unsafeUninitializedCapacity: plain.count + 256) { to, count in
        count = compression_encode_buffer(
          to.baseAddress!, plain.count + 256, plain, plain.count, nil, COMPRESSION_ZLIB)
      }
      let body = isPacked ? packed : plain
      let about =
        little(isPacked ? 8 : 0, 2) + little(0, 4) + little(0, 4) + little(body.count, 4)
        + little(plain.count, 4) + little(name.utf8.count, 2) + little(0, 2)
      list += Data([0x50, 0x4B, 1, 2]) + little(20, 2) + little(20, 2) + little(0, 2) + about
      list += little(0, 2) + little(0, 2) + little(0, 2) + little(0, 4) + little(out.count, 4)
      list += Data(name.utf8)
      out +=
        Data([0x50, 0x4B, 3, 4]) + little(20, 2) + little(0, 2) + about + Data(name.utf8) + body
    }
    let at = out.count
    return out + list + Data([0x50, 0x4B, 5, 6]) + little(0, 4) + little(files.count, 2)
      + little(files.count, 2) + little(list.count, 4) + little(at, 4) + little(0, 2)
  }
}
