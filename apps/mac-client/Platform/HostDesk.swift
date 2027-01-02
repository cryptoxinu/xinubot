import Foundation
import Security
import XPC
import XinuProtocol
import XinuSync

/// Xinu Host of the same installation, and the one way to it: a service in the application group that the two apps share
/// (L35, rule 4). A link, a file or the pasteboard hands over nothing.
struct HostDesk: Sendable {
  /// Beside this app, wherever that lies.
  let path: String
  let requirement: String
  let isSigned: @Sendable (_ path: String, _ requirement: String) -> Bool
  let connect: @Sendable () -> xpc_connection_t

  init(
    path: String, requirement: String,
    isSigned: @escaping @Sendable (String, String) -> Bool = Self.isWhole,
    connect: @escaping @Sendable () -> xpc_connection_t
  ) {
    self.path = path
    self.requirement = requirement
    self.isSigned = isSigned
    self.connect = connect
  }

  /// Nil in a build that nobody signed: it knows no host by a signature, so it hands nothing over.
  init?(_ info: [String: Any]?, beside app: String) {
    guard let info, let service = info["XinuOfferService"] as? String,
      let client = info["CFBundleIdentifier"] as? String, client.hasSuffix(".client"),
      let requirement = Self.requirement(
        team: info["XinuTeam"] as? String ?? "",
        identifier: client.dropLast("client".count) + "host")
    else { return nil }
    self.init(
      path: (app as NSString).deletingLastPathComponent + "/Xinu Host.app",
      requirement: requirement,
      connect: { xpc_connection_create_mach_service(service, nil, 0) })
  }

  /// Nil when a part could change the meaning of the rule.
  static func requirement(team: String, identifier: String) -> String? {
    let isPlain = { (text: String) in
      !text.isEmpty
        && text.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == ".") }
    }
    guard isPlain(team), isPlain(identifier) else { return nil }
    return "anchor apple generic and identifier \"\(identifier)\""
      + " and certificate leaf[subject.OU] = \"\(team)\""
  }

  /// Whoever runs under that name is asked for the same signature again, at each message.
  func hand(_ offer: PairingOffer, _ secret: Data) async throws -> any HostTalk {
    guard FileManager.default.fileExists(atPath: path) else { throw OfferFailure.hostSilent }
    guard isSigned(path, requirement) else { throw OfferFailure.hostForged }
    let talk = try HostConnection(connect(), requirement: requirement, path: path)
    talk.give(try JSONEncoder().encode(offer), secret)
    return talk
  }

  /// The signature is whole, with everything inside the app, and it is the one that is asked for.
  @Sendable static func isWhole(_ path: String, _ requirement: String) -> Bool {
    var code: SecStaticCode?
    var rule: SecRequirement?
    guard
      SecStaticCodeCreateWithPath(URL(filePath: path) as CFURL, [], &code) == errSecSuccess,
      let code,
      SecRequirementCreateWithString(requirement as CFString, [], &rule) == errSecSuccess,
      let rule
    else { return false }
    let all = SecCSFlags(
      rawValue: kSecCSCheckAllArchitectures | kSecCSStrictValidate | kSecCSCheckNestedCode
        | kSecCSRestrictSymlinks)
    return SecStaticCodeCheckValidity(code, all, rule) == errSecSuccess
  }
}

/// One offer in the hands of Xinu Host.
private final class HostConnection: HostTalk {
  let words: AsyncThrowingStream<HostWord, any Error>
  private let say: AsyncThrowingStream<HostWord, any Error>.Continuation
  private let queue = DispatchQueue(label: "xinu.host-desk")
  /// XPC objects may be used from any thread; the Swift overlay only does not say so.
  private nonisolated(unsafe) let connection: xpc_connection_t

  init(_ connection: xpc_connection_t, requirement: String, path: String) throws {
    (words, say) = AsyncThrowingStream.makeStream()
    self.connection = connection
    xpc_connection_set_target_queue(connection, queue)
    let isAsked = xpc_connection_set_peer_code_signing_requirement(connection, requirement) == 0
    xpc_connection_set_event_handler(connection) { [say] event in
      guard xpc_get_type(event) == XPC_TYPE_DICTIONARY else {
        return say.finish(throwing: Self.failure(event))
      }
      guard Self.program(of: event) == path else {
        return say.finish(throwing: OfferFailure.hostForged)
      }
      if let opened: PairingOpened = Self.value(event, "opened") { say.yield(.opened(opened)) }
    }
    xpc_connection_activate(connection)
    guard isAsked else {
      xpc_connection_cancel(connection)
      throw OfferFailure.hostForged
    }
  }

  func give(_ offer: Data, _ secret: Data) {
    let message = Self.message(["offer": offer, "secret": secret])
    xpc_connection_send_message_with_reply(connection, message, queue) { [say] reply in
      guard xpc_get_type(reply) == XPC_TYPE_DICTIONARY else {
        return say.finish(throwing: Self.failure(reply))
      }
      if let status: PairStatus = Self.value(reply, "status") { say.yield(.paired(status)) }
      say.finish()
    }
  }

  func answer(_ answer: SignedPairing) {
    guard let text = try? JSONEncoder().encode(answer) else { return }
    xpc_connection_send_message(connection, Self.message(["answer": text]))
  }

  /// What was said still goes out. Then the host sees that nobody waits here, and takes its question back.
  func close() {
    say.finish()
    xpc_connection_send_barrier(connection) { [self] in xpc_connection_cancel(connection) }
  }

  private static func failure(_ error: xpc_object_t) -> OfferFailure {
    xpc_equal(error, XPC_ERROR_PEER_CODE_SIGNING_REQUIREMENT) ? .hostForged : .hostSilent
  }

  private static func message(_ parts: [String: Data]) -> xpc_object_t {
    let message = xpc_dictionary_create_empty()
    for (key, data) in parts {
      data.withUnsafeBytes { bytes in
        guard let start = bytes.baseAddress else { return }
        xpc_dictionary_set_data(message, key, start, bytes.count)
      }
    }
    return message
  }

  private static func value<T: Decodable>(_ message: xpc_object_t, _ key: String) -> T? {
    var length = 0
    guard let bytes = xpc_dictionary_get_data(message, key, &length) else { return nil }
    return try? JSONDecoder().decode(T.self, from: Data(bytes: bytes, count: length))
  }

  /// Where the program lies that sent this very message.
  private static func program(of message: xpc_object_t) -> String? {
    var code: SecCode?
    var still: SecStaticCode?
    var url: CFURL?
    guard SecCodeCreateWithXPCMessage(message, [], &code) == errSecSuccess, let code,
      SecCodeCopyStaticCode(code, [], &still) == errSecSuccess, let still,
      SecCodeCopyPath(still, [], &url) == errSecSuccess,
      let path = (url as URL?)?.path(percentEncoded: false)
    else { return nil }
    return path.hasSuffix("/") ? String(path.dropLast()) : path
  }
}
