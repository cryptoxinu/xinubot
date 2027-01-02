import Foundation
import Testing

@testable import DaemonHost

@Suite("near.device") struct NearDeviceTests {
  @Test func everyAddressOnEveryInterfaceCounts() throws {
    let facts = try #require(try TestRouteTable.facts(TestRouteTable.home))
    let home = try #require(facts.home)
    let own = try #require(home.v4)
    let router = try #require(facts.waysOut?.first)
    let network = NetworkNow(mark: "home", home: home, waysOut: facts.waysOut)
    let device = TestRouteTable.neighbour
    let face = try #require(TestRouteTable.interfaces.values.first { $0.name == home.interface })
    let subnet = try #require(face.own.first { $0.address.text == own })
    let base = subnet.address.network(subnet.bits)
    let mask = NetworkAddress([255, 255, 255, 255]).network(subnet.bits)
    let broadcast = zip(base, mask).map { $0.0 | ~$0.1 }

    func refused(_ address: String, also: NetworkInterface.Own? = nil) -> Bool {
      var faces = TestRouteTable.interfaces
      if let also { faces[5]?.own.append(also) }
      return
        (try? NearDevice(
          address: address, interface: home.interface, port: 80, mark: "home",
          now: network, faces: faces)) == nil
    }
    #expect(!refused(device))
    for address in [
      "127.0.0.1", "127.3.4.5", "::1", "::ffff:\(own)", own, router,
      NetworkAddress.text(broadcast), NetworkAddress.text(base), "192.0.2.8", "198.51.100.8",
      "localhost", "\(device)\0x",
    ] {
      #expect(refused(address))
    }
    #expect(refused(device, also: TestRouteTable.own(device, 32)))
    #expect(refused(device, also: TestRouteTable.own("::ffff:\(device)", 128)))
  }
}
