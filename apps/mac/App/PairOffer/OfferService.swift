import DaemonHost
import Foundation
import HelperCore
import Security
import Synchronization
import XPC
import XinuProtocol

/// Takes the offer of the chat app on this Mac: one service in the application group, and no other way (rule 13).
///
/// A message is a dictionary with `offer`, the JSON of a `PairingOffer`, and `secret`, its 32 bytes. While its window is
/// open the app hears `opened`, the JSON of a `PairingOpened`, and sends `answer`, the JSON of a `SignedPairing`. The
/// reply holds `status`, the JSON of a `PairStatus`, or `refused`. macOS drops a peer of another team or identifier
/// before a message arrives; the place of the app is read from the audit token of the message itself.
final class OfferService: Sendable {
  typealias Tell = @Sendable (PairingOpened) -> Void
  typealias Take = @Sendable (PairingOffer, Data, @escaping Tell) async -> OfferAnswer
  static let largest = 16 * 1024

  private let queue = DispatchQueue(label: "xinu.offer")
  /// XPC objects may be used from any thread; the Swift overlay only does not say so.
  private nonisolated(unsafe) let listener: xpc_connection_t
  private let requirement: String
  private let client: String
  private let take: Take
  private let answered: @Sendable (SignedPairing) async -> Void

  /// `client` is where the chat app has to lie. `service` nil makes a listener without a name, which only a test can reach.
  init?(
    service: String?, peer requirement: String?, client: String, take: @escaping Take,
    answered: @escaping @Sendable (SignedPairing) async -> Void
  ) {
    guard let requirement else { return nil }
    self.requirement = requirement
    self.take = take
    self.answered = answered
    self.client = client
    if let service {
      listener = xpc_connection_create_mach_service(
        service, queue, UInt64(XPC_CONNECTION_MACH_SERVICE_LISTENER))
    } else {
      listener = xpc_connection_create(nil, queue)
    }
    xpc_connection_set_event_handler(listener) { [weak self] event in
      if xpc_get_type(event) == XPC_TYPE_CONNECTION { self?.accept(event) }
    }
    xpc_connection_activate(listener)
  }

  deinit { xpc_connection_cancel(listener) }

  var endpoint: xpc_endpoint_t { xpc_endpoint_create(listener) }

  private func accept(_ peer: xpc_connection_t) {
    guard xpc_connection_set_peer_code_signing_requirement(peer, requirement) == 0 else {
      return xpc_connection_cancel(peer)
    }
    let asking = Mutex<[UUID: Task<Void, Never>]>([:])
    xpc_connection_set_event_handler(peer) { [self] event in
      guard xpc_get_type(event) == XPC_TYPE_DICTIONARY else {
        // The app went away, so nobody waits for a window any more.
        return asking.withLock { for one in $0.values { one.cancel() } }
      }
      let message = Message(event)
      let isOurs = programPath(of: event) == client
      // Its digits are answered only by whoever has an offer open here.
      if isOurs, let answer: SignedPairing = Self.value(event, "answer") {
        guard asking.withLock({ !$0.isEmpty }) else { return }
        Task { [answered] in await answered(answer) }
        return
      }
      guard isOurs, let (offer, secret) = Self.read(event) else { return message.answer(.refused) }
      let id = UUID()
      asking.withLock {
        $0[id] = Task { [take] in
          message.answer(await take(offer, secret, message.tell))
          asking.withLock { _ = $0.removeValue(forKey: id) }
        }
      }
    }
    xpc_connection_activate(peer)
  }

  private static func read(_ event: xpc_object_t) -> (PairingOffer, Data)? {
    guard let secret = data(event, "secret"), let offer: PairingOffer = value(event, "offer")
    else { return nil }
    return (offer, secret)
  }

  private static func value<T: Decodable>(_ event: xpc_object_t, _ key: String) -> T? {
    data(event, key).flatMap { try? JSONDecoder().decode(T.self, from: $0) }
  }

  private static func data(_ event: xpc_object_t, _ key: String) -> Data? {
    var length = 0
    guard let bytes = xpc_dictionary_get_data(event, key, &length), length <= largest else {
      return nil
    }
    return Data(bytes: bytes, count: length)
  }

  /// A message that is answered once, from whatever task has the answer.
  private struct Message: @unchecked Sendable {
    private let reply: xpc_object_t?
    private let peer: xpc_connection_t?
    init(_ event: xpc_object_t) {
      reply = xpc_dictionary_create_reply(event)
      peer = xpc_dictionary_get_remote_connection(event)
    }
    /// Before the answer, and beside it.
    func tell(_ opened: PairingOpened) {
      guard let peer, let text = try? JSONEncoder().encode(opened) else { return }
      let news = xpc_dictionary_create_empty()
      Self.put(text, "opened", in: news)
      xpc_connection_send_message(peer, news)
    }
    func answer(_ answer: OfferAnswer) {
      guard let reply, let peer else { return }
      if case .confirmed(let status) = answer, let text = try? JSONEncoder().encode(status) {
        Self.put(text, "status", in: reply)
      } else {
        xpc_dictionary_set_bool(reply, "refused", true)
      }
      xpc_connection_send_message(peer, reply)
    }
    private static func put(_ text: Data, _ key: String, in message: xpc_object_t) {
      text.withUnsafeBytes { bytes in
        guard let start = bytes.baseAddress else { return }
        xpc_dictionary_set_data(message, key, start, bytes.count)
      }
    }
  }
}
