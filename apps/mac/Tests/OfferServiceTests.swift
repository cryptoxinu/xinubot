import Foundation
import HelperCore
import Synchronization
import Testing
import XPC
import XinuProtocol

@testable import XinuHost

/// The app plays both sides here, over a listener without a name.
@Suite("pairing-offer-service") struct OfferServiceTests {
  /// True for every program, as a test build has no team.
  static let anyone = #"identifier "a" or !identifier "a""#
  let offer = PairingOffer(
    offerId: "o", name: "This Mac", kind: .mac, signPub: "k", hostInstalled: true, issuedAt: 1,
    expiresAt: 2,
    proof: "p")

  final class Seen: Sendable {
    let offers = Mutex<[PairingOffer]>([])
  }

  static let opened = PairingOpened(
    pairingId: "one", deviceId: "dev", daemonPub: "pub", sixDigits: "012345", expiresAt: 9)
  static let status = PairStatus(
    deviceId: "dev", epoch: 3, daemonPub: "pub", hostTag: "tag",
    link: LinkPlace(id: "id", relays: []))

  func service(
    _ seen: Seen, requirement: String = anyone, client: String = Bundle.main.bundlePath
  ) throws -> OfferService {
    let service = OfferService(
      service: nil, peer: requirement, client: client,
      take: { offer, secret, _ in
        seen.offers.withLock { $0.append(offer) }
        return secret == Data([1, 2]) ? .confirmed(Self.status) : .refused
      }, answered: { _ in })
    return try #require(service)
  }

  func ask(_ service: OfferService, secret: Data = Data([1, 2]), text: Data? = nil) async throws
    -> [String: String]
  {
    let text = try text ?? JSONEncoder().encode(offer)
    let connection = xpc_connection_create_from_endpoint(service.endpoint)
    xpc_connection_set_event_handler(connection) { _ in }
    xpc_connection_activate(connection)
    defer { xpc_connection_cancel(connection) }
    let message = xpc_dictionary_create_empty()
    text.withUnsafeBytes { xpc_dictionary_set_data(message, "offer", $0.baseAddress!, $0.count) }
    secret.withUnsafeBytes { xpc_dictionary_set_data(message, "secret", $0.baseAddress!, $0.count) }
    return await withCheckedContinuation { done in
      xpc_connection_send_message_with_reply(connection, message, nil) { reply in
        guard xpc_get_type(reply) == XPC_TYPE_DICTIONARY else {
          return done.resume(returning: ["error": "dropped"])
        }
        var answer: [String: String] = [:]
        if let status: PairStatus = Self.value(reply, "status") {
          answer["hostTag"] = status == Self.status ? status.hostTag : "another status"
        }
        if xpc_dictionary_get_bool(reply, "refused") { answer["refused"] = "true" }
        done.resume(returning: answer)
      }
    }
  }

  static func value<T: Decodable>(_ message: xpc_object_t, _ key: String) -> T? {
    var length = 0
    guard let bytes = xpc_dictionary_get_data(message, key, &length) else { return nil }
    return try? JSONDecoder().decode(T.self, from: Data(bytes: bytes, count: length))
  }

  /// The app hears its digits while the window is open, and what it says to them goes on. Before that nothing does.
  @Test func theAppHearsItsDigitsAndAnswersThem() async throws {
    let (answers, say) = AsyncStream.makeStream(of: SignedPairing.self)
    let (ends, end) = AsyncStream.makeStream(of: Void.self)
    let made = OfferService(
      service: nil, peer: Self.anyone, client: Bundle.main.bundlePath,
      take: { _, _, tell in
        tell(Self.opened)
        for await _ in ends { break }
        return .refused
      }, answered: { say.yield($0) })
    let service = try #require(made)
    let connection = xpc_connection_create_from_endpoint(service.endpoint)
    let send = { (parts: [String: Data]) in
      let message = xpc_dictionary_create_empty()
      for (key, data) in parts {
        data.withUnsafeBytes { xpc_dictionary_set_data(message, key, $0.baseAddress!, $0.count) }
      }
      xpc_connection_send_message(connection, message)
    }
    let (heard, hear) = AsyncStream.makeStream(of: PairingOpened?.self)
    xpc_connection_set_event_handler(connection) { event in
      guard xpc_get_type(event) == XPC_TYPE_DICTIONARY else { return }
      hear.yield(Self.value(event, "opened"))
    }
    xpc_connection_activate(connection)
    defer { xpc_connection_cancel(connection) }
    let answer = { try JSONEncoder().encode(SignedPairing(body: $0, signature: "s")) }
    // Too early: this one has no window yet.
    send(["answer": try answer("early")])
    send(["offer": try JSONEncoder().encode(offer), "secret": Data([1, 2])])
    for await opened in heard {
      #expect(opened == Self.opened)
      break
    }
    send(["answer": try answer("yes")])
    for await said in answers {
      #expect(said.body == "yes")
      break
    }
    end.yield()
  }

  @Test func theAnswerCarriesTheTagOrNothingButNo() async throws {
    let seen = Seen()
    let service = try service(seen)
    #expect(try await ask(service) == ["hostTag": "tag"])
    #expect(try await ask(service, secret: Data([3])) == ["refused": "true"])
    #expect(seen.offers.withLock { $0 } == [offer, offer])
  }

  @Test func anotherSignerNeverReachesTheHelper() async throws {
    let seen = Seen()
    let requirement = try #require(testConfig.client.requirement)
    #expect(try await ask(service(seen, requirement: requirement)) == ["error": "dropped"])
    #expect(seen.offers.withLock { $0.isEmpty })
  }

  @Test func theAppAtAnotherPlaceIsRefused() async throws {
    let seen = Seen()
    #expect(
      try await ask(service(seen, client: "/Applications/Xinu Bot.app")) == ["refused": "true"])
    #expect(seen.offers.withLock { $0.isEmpty })
  }

  @Test func whatIsNoOfferIsRefused() async throws {
    let seen = Seen()
    let service = try service(seen)
    #expect(try await ask(service, text: Data("{}".utf8)) == ["refused": "true"])
    let long = Data(repeating: 32, count: OfferService.largest + 1)
    #expect(try await ask(service, text: long) == ["refused": "true"])
    #expect(seen.offers.withLock { $0.isEmpty })
  }

  @Test func aPeerThatGoesAwayEndsTheQuestion() async throws {
    let (asked, isAsked) = AsyncStream.makeStream(of: Void.self)
    let (over, isOver) = AsyncStream.makeStream(of: Void.self)
    let made = OfferService(
      service: nil, peer: Self.anyone, client: Bundle.main.bundlePath,
      take: { _, _, _ in
        isAsked.yield()
        while !Task.isCancelled { await Task.yield() }
        isOver.yield()
        return .refused
      }, answered: { _ in })
    let service = try #require(made)
    let connection = xpc_connection_create_from_endpoint(service.endpoint)
    xpc_connection_set_event_handler(connection) { _ in }
    xpc_connection_activate(connection)
    let message = xpc_dictionary_create_empty()
    let text = try JSONEncoder().encode(offer)
    text.withUnsafeBytes { xpc_dictionary_set_data(message, "offer", $0.baseAddress!, $0.count) }
    xpc_dictionary_set_data(message, "secret", "ab", 2)
    xpc_connection_send_message(connection, message)
    // A second question does not hide the first.
    xpc_connection_send_message(connection, message)
    for _ in 0..<2 { for await _ in asked { break } }
    xpc_connection_cancel(connection)
    for _ in 0..<2 { for await _ in over { break } }
  }
}
