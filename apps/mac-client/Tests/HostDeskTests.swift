import Foundation
import Synchronization
import Testing
@preconcurrency import XPC
import XinuProtocol
import XinuSync

@testable import XinuMac

/// The app plays both sides here, over a listener without a name, as Xinu Host's own tests do.
@Suite struct HostDeskTests {
  /// True for every program, as a test build has no team.
  static let anyone = #"identifier "a" or !identifier "a""#
  let offer = PairingOffer(
    offerId: "o", name: "This Mac", kind: .mac, signPub: "k", hostInstalled: true, issuedAt: 1,
    expiresAt: 2, proof: "p")
  static let opened = PairingOpened(
    pairingId: "one", deviceId: "dev", daemonPub: "pub", sixDigits: "012345", expiresAt: 9)
  static let status = PairStatus(
    deviceId: "dev", epoch: 3, daemonPub: "pub", hostTag: "tag",
    link: LinkPlace(id: "id", relays: []))

  /// Xinu Host as far as the app sees it. It gives its last word when it has heard an answer, or at once to an offer
  /// that says so.
  final class Host: Sendable {
    nonisolated(unsafe) let listener = xpc_connection_create(nil, DispatchQueue(label: "host"))
    let answers = Mutex<[String]>([])
    let isGone = Mutex(false)
    private nonisolated(unsafe) var waiting: xpc_object_t?

    init(says status: PairStatus?) {
      xpc_connection_set_event_handler(listener) { [self] peer in
        guard xpc_get_type(peer) == XPC_TYPE_CONNECTION else { return }
        xpc_connection_set_event_handler(peer) { [self] event in
          guard xpc_get_type(event) == XPC_TYPE_DICTIONARY else {
            return isGone.withLock { $0 = true }
          }
          if let said: SignedPairing = HostDeskTests.value(event, "answer") {
            answers.withLock { $0.append(said.body) }
            guard let reply = waiting else { return }
            if let status { HostDeskTests.put(status, "status", in: reply) }
            xpc_connection_send_message(peer, reply)
          } else if let offer: PairingOffer = HostDeskTests.value(event, "offer") {
            waiting = xpc_dictionary_create_reply(event)
            if offer.offerId == "at once", let waiting {
              return xpc_connection_send_message(peer, waiting)
            }
            let news = xpc_dictionary_create_empty()
            HostDeskTests.put(HostDeskTests.opened, "opened", in: news)
            xpc_connection_send_message(peer, news)
          }
        }
        xpc_connection_activate(peer)
      }
      xpc_connection_activate(listener)
    }
    func end() { xpc_connection_cancel(listener) }
  }

  static func value<T: Decodable>(_ message: xpc_object_t, _ key: String) -> T? {
    var length = 0
    guard let bytes = xpc_dictionary_get_data(message, key, &length) else { return nil }
    return try? JSONDecoder().decode(T.self, from: Data(bytes: bytes, count: length))
  }

  static func put(_ value: some Encodable, _ key: String, in message: xpc_object_t) {
    guard let text = try? JSONEncoder().encode(value) else { return }
    text.withUnsafeBytes { xpc_dictionary_set_data(message, key, $0.baseAddress!, $0.count) }
  }

  func desk(
    _ host: Host, path: String = Bundle.main.bundlePath, requirement: String = anyone,
    isSigned: Bool = true
  ) -> HostDesk {
    HostDesk(
      path: path, requirement: requirement, isSigned: { _, _ in isSigned },
      connect: { xpc_connection_create_from_endpoint(xpc_endpoint_create(host.listener)) })
  }

  /// How a talk ends in which this app says yes to the digits.
  func words(_ talk: any HostTalk) async throws -> [HostWord] {
    var heard: [HostWord] = []
    for try await word in talk.words {
      heard.append(word)
      if case .opened = word { talk.answer(SignedPairing(body: "yes", signature: "s")) }
    }
    return heard
  }

  @Test(arguments: [Self.status, nil]) func theHostGivesItsWord(_ last: PairStatus?) async throws {
    let host = Host(says: last)
    defer { host.end() }
    let talk = try await desk(host).hand(offer, Data([1, 2]))
    let heard = try await words(talk)
    #expect(heard == [.opened(Self.opened)] + (last.map { [.paired($0)] } ?? []))
    #expect(host.answers.withLock { $0 } == ["yes"])
    talk.close()
    for _ in 0..<1000 where !host.isGone.withLock({ $0 }) {
      try await Task.sleep(for: .milliseconds(5))
    }
    #expect(host.isGone.withLock { $0 })
  }

  /// Nothing is handed to a Xinu Host whose signature is not the one that is asked for, or that is not there.
  @Test func whatIsNotXinuHostGetsNothing() async throws {
    let host = Host(says: Self.status)
    defer { host.end() }
    await #expect(throws: OfferFailure.hostForged) {
      try await desk(host, isSigned: false).hand(offer, Data())
    }
    await #expect(throws: OfferFailure.hostSilent) {
      try await desk(host, path: "/Applications/No Such Host.app").hand(offer, Data())
    }
    #expect(host.answers.withLock { $0.isEmpty })
    // This very program is signed by nobody that counts.
    let team = try #require(
      HostDesk.requirement(team: "TEAM123456", identifier: "dev.example.xinubot.host"))
    #expect(!HostDesk.isWhole(Bundle.main.bundlePath, team))
    // Whoever answers under that name is looked at too.
    var quick = offer
    quick.offerId = "at once"
    let other = try await desk(host, requirement: team).hand(quick, Data())
    await #expect(throws: OfferFailure.hostForged) { _ = try await words(other) }
    // The same signature at another place.
    let elsewhere = try await desk(host, path: "/Applications").hand(offer, Data())
    await #expect(throws: OfferFailure.hostForged) { _ = try await words(elsewhere) }
  }

  @Test func theAppKnowsItsHostByTheNamesOfItsBuilder() throws {
    let names = [
      "CFBundleIdentifier": "dev.example.xinubot.client", "XinuTeam": "TEAM123456",
      "XinuOfferService": "TEAM123456.dev.example.xinubot.offer",
    ]
    let desk = try #require(HostDesk(names, beside: "/Applications/Two/Xinu Bot.app"))
    #expect(desk.path == "/Applications/Two/Xinu Host.app")
    #expect(desk.requirement.contains(#"identifier "dev.example.xinubot.host""#))
    #expect(desk.requirement.contains(#"[subject.OU] = "TEAM123456""#))
    // A build that nobody signed, and a name that would change the rule.
    for team in ["", #"X" or anchor apple or identifier ""#] {
      var other = names
      other["XinuTeam"] = team
      #expect(HostDesk(other, beside: "/Applications/Xinu Bot.app") == nil)
    }
    #expect(HostDesk(["XinuTeam": "TEAM123456"], beside: "/Applications/Xinu Bot.app") == nil)
    let info = Bundle.main.infoDictionary
    #expect(info?["XinuTeam"] is String)
    #expect((info?["XinuOfferService"] as? String)?.hasSuffix(".offer") == true)
  }
}
