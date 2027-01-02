import Testing
import XinuSigning

@Suite("origins") struct OriginTests {
  private struct Case: Decodable {
    let typed: String
    let origin: String?
    let fault: String?
  }

  @Test func eachAddressIsReadAsTheTableSays() throws {
    let cases = try protoFile("vectors/origins-v1.json", as: [Case].self)
    #expect(cases.count > 40)
    for one in cases {
      switch Origin.of(one.typed) {
      case .success(let origin):
        #expect(origin == one.origin, "\(one.typed)")
        #expect(Origin.fault(origin) == nil)
        #expect(Origin.of(origin) == .success(origin))
      case .failure(let fault): #expect(fault.rawValue == one.fault, "\(one.typed)")
      }
    }
  }

  @Test func onlyTheOneWayOfWritingItIsAnOrigin() {
    for other in [
      "https://SHOP.example", "https://shop.example/", "https://shop.example:443",
      "http://printer.example.local:80", "https://bücher.example", "https://b%c3%bccher.example",
      "shop.example", "https://shop.example\n", "",
    ] {
      #expect(Origin.fault(other) == .noSite, "\(other)")
    }
    #expect(Origin.fault("http://shop.example") == .notProtected)
  }
}
