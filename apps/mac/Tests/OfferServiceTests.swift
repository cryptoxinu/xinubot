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
    offerId: "o", name: "This Mac", signPub: "k", hostInstalled: true, issuedAt: 1, expiresAt: 2,
    proof: "p")

  final class Seen: Sendable {
    let offers = Mutex<[PairingOffer]>([])
  }

  func service(
    _ seen: Seen, requirement: String = anyone, atItsPlace: Bool = true
  ) throws -> OfferService {
    let service = OfferService(
      service: nil, peer: requirement,
      take: { offer, secret in
        seen.offers.withLock { $0.append(offer) }
        return secret == Data([1, 2]) ? .confirmed(hostTag: "tag") : .refused
      }, isAtItsPlace: { _ in atItsPlace })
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
        if let tag = xpc_dictionary_get_string(reply, "hostTag") {
          answer["hostTag"] = String(cString: tag)
        }
        if xpc_dictionary_get_bool(reply, "refused") { answer["refused"] = "true" }
        done.resume(returning: answer)
      }
    }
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
    #expect(try await ask(service(seen, atItsPlace: false)) == ["refused": "true"])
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

  @Test func thePlaceIsReadFromTheMessage() async throws {
    let place = Mutex<String?>(nil)
    let made = OfferService(
      service: nil, peer: Self.anyone, take: { _, _ in .refused },
      isAtItsPlace: { message in
        place.withLock { $0 = OfferService.path(of: message) }
        return true
      })
    let service = try #require(made)
    _ = try await ask(service)
    #expect(place.withLock { $0 } == Bundle.main.bundlePath)
  }

  @Test func aPeerThatGoesAwayEndsTheQuestion() async throws {
    let (asked, isAsked) = AsyncStream.makeStream(of: Void.self)
    let (over, isOver) = AsyncStream.makeStream(of: Void.self)
    let made = OfferService(
      service: nil, peer: Self.anyone,
      take: { _, _ in
        isAsked.yield()
        while !Task.isCancelled { await Task.yield() }
        isOver.yield()
        return .refused
      }, isAtItsPlace: { _ in true })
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
