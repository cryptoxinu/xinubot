import DaemonHost
import Foundation
import HelperCore
import Security
import Synchronization
import XPC
import XinuProtocol

/// Takes the offer of the chat app on this Mac: one service in the application group, and no other way (rule 13).
///
/// A message is a dictionary with `offer`, the JSON of a `PairingOffer`, and `secret`, its 32 bytes. The answer holds
/// `hostTag`, or `refused`. macOS drops a peer of another team or identifier before a message arrives; the place of the
/// app is read from the audit token of the message itself.
final class OfferService: Sendable {
  typealias Take = @Sendable (PairingOffer, Data) async -> OfferAnswer
  static let largest = 16 * 1024

  private let queue = DispatchQueue(label: "xinu.offer")
  /// XPC objects may be used from any thread; the Swift overlay only does not say so.
  private nonisolated(unsafe) let listener: xpc_connection_t
  private let requirement: String
  private let isAtItsPlace: @Sendable (xpc_object_t) -> Bool
  private let take: Take

  /// `service` nil makes a listener without a name, which only a test can reach.
  init?(
    service: String?, peer requirement: String?, take: @escaping Take,
    isAtItsPlace: @escaping @Sendable (xpc_object_t) -> Bool = {
      OfferService.path(of: $0) == HostConfig.clientPath
    }
  ) {
    guard let requirement else { return nil }
    self.requirement = requirement
    self.take = take
    self.isAtItsPlace = isAtItsPlace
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
      guard isAtItsPlace(event), let (offer, secret) = Self.read(event) else {
        return message.answer(.refused)
      }
      let id = UUID()
      asking.withLock {
        $0[id] = Task { [take] in
          message.answer(await take(offer, secret))
          asking.withLock { _ = $0.removeValue(forKey: id) }
        }
      }
    }
    xpc_connection_activate(peer)
  }

  private static func read(_ event: xpc_object_t) -> (PairingOffer, Data)? {
    guard let text = data(event, "offer"), let secret = data(event, "secret"),
      let offer = try? JSONDecoder().decode(PairingOffer.self, from: text)
    else { return nil }
    return (offer, secret)
  }

  private static func data(_ event: xpc_object_t, _ key: String) -> Data? {
    var length = 0
    guard let bytes = xpc_dictionary_get_data(event, key, &length), length <= largest else {
      return nil
    }
    return Data(bytes: bytes, count: length)
  }

  /// Where the program lies that sent this very message.
  static func path(of message: xpc_object_t) -> String? {
    var code: SecCode?
    var still: SecStaticCode?
    var url: CFURL?
    guard SecCodeCreateWithXPCMessage(message, [], &code) == errSecSuccess, let code,
      SecCodeCopyStaticCode(code, [], &still) == errSecSuccess, let still,
      SecCodeCopyPath(still, [], &url) == errSecSuccess
    else { return nil }
    return (url as URL?)?.path(percentEncoded: false).trimmingSuffix("/")
  }

  /// A message that is answered once, from whatever task has the answer.
  private struct Message: @unchecked Sendable {
    private let reply: xpc_object_t?
    private let peer: xpc_connection_t?
    init(_ event: xpc_object_t) {
      reply = xpc_dictionary_create_reply(event)
      peer = xpc_dictionary_get_remote_connection(event)
    }
    func answer(_ answer: OfferAnswer) {
      guard let reply, let peer else { return }
      switch answer {
      case .confirmed(let tag): xpc_dictionary_set_string(reply, "hostTag", tag)
      case .refused: xpc_dictionary_set_bool(reply, "refused", true)
      }
      xpc_connection_send_message(peer, reply)
    }
  }
}

extension String {
  fileprivate func trimmingSuffix(_ suffix: String) -> String {
    hasSuffix(suffix) ? String(dropLast(suffix.count)) : self
  }
}
