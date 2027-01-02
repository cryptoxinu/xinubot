import Foundation
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuSigning
import XinuVerify

public enum DaemonError: Error, Equatable {
  /// The answer was not signed by the pinned key.
  case notVerified
  /// The host answers and the daemon does not.
  case down
  /// Signed by the pinned key, so it may be believed.
  case refused(ErrorBody)
  /// A refusal that nobody signed. It never wipes anything.
  case unsigned(ErrorBody)
  /// The clocks differ by this many seconds.
  case clock(Int)
  /// The pinned key signed the greeting, and the versions do not meet.
  case tooOld(LinkState.TooOld)
  case unreadable

  public var body: ErrorBody? {
    if case .refused(let body) = self { body } else { nil }
  }

  public var code: ErrorCode? { body?.code }
}

/// Signs each request as it is sent, with a fresh time and nonce, and checks each answer against the pinned key.
struct Daemon: Sendable {
  let transport: any Transport
  let signer: any DeviceSigner
  /// The device id; while pairing, the id of the claimed key.
  let deviceId: String
  let daemonPub: String
  var epoch: Int?
  var spoken = Spoken()
  /// The copy that it speaks to, where that is a try-out, which the same daemon leads to and signs for (R-569). Each
  /// request and each stream names it, and the signature of this device covers that.
  var tryOut: String?
  var now: @Sendable () -> Date = { Date() }

  /// The same daemon by another way, with what is known of it: an older one is spared the same things there.
  func over(_ other: any Transport) -> Daemon {
    Daemon(
      transport: other, signer: signer, deviceId: deviceId, daemonPub: daemonPub, epoch: epoch,
      spoken: spoken, tryOut: tryOut, now: now)
  }

  static let prefix = "/v1"
  var isTryOut: Bool { tryOut != nil }

  /// Sends nothing but a random number and the versions of this app. Throws unless the pinned key signed it, and then
  /// when the versions do not meet. Gives the newest one that the daemon speaks.
  func hello() async throws -> Int {
    let answer = try await Self.hello(transport)
    guard answer.daemonPub == daemonPub else { throw DaemonError.notVerified }
    if let side = answer.tooOld { throw DaemonError.tooOld(side) }
    return answer.protocol.max
  }

  /// The answer with the key that signed it, checked against itself only.
  static func hello(_ transport: any Transport) async throws -> HelloAnswer {
    try await greeting {
      let answer = try await transport.send($0)
      if (502...504).contains(answer.status) { throw DaemonError.down }
      return answer
    }
  }

  static func greeting(_ send: (WireRequest) async throws -> WireAnswer) async throws -> HelloAnswer
  {
    let nonce = Wire.nonce()
    let body = try JSONEncoder().encode(HelloRequest(nonce: nonce, protocol: .own))
    let answer = try await send(
      WireRequest(method: "POST", path: prefix + "/hello", headers: json, body: body))
    // Too many at once, for one. Nothing private was sent, and the next try asks again.
    if answer.status != 200,
      let error = try? JSONDecoder().decode(ErrorBody.self, from: answer.body)
    {
      throw DaemonError.unsigned(error)
    }
    guard answer.status == 200,
      let hello = try? JSONDecoder().decode(HelloAnswer.self, from: answer.body),
      verifySignature(
        Wire.hello(nonce: nonce, protocol: hello.protocol, refused: hello.refused),
        hello.signature, hello.daemonPub)
    else { throw DaemonError.notVerified }
    answer.onVerifiedGreeting?(hello.daemonPub)
    return hello
  }

  /// Whether the daemon with this key came back from a backup that holds the secret of this device. The question is a
  /// random number and says nothing of who asks (contracts, section 14).
  static func isSuccessor(
    _ transport: any Transport, daemonPub: String, secret: Data
  ) async throws -> Bool {
    guard let keyHash = Wire.keyHash(daemonPub) else { return false }
    // The answer to one number is worth nothing for another, so a proof that somebody heard before does not pass.
    let (nonce, question) = (Wire.nonce(), Wire.nonce())
    var headers = json
    headers["X-Xinu-Nonce"] = nonce
    let answer = try await transport.send(
      WireRequest(
        method: "POST", path: prefix + "/pair/successor", headers: headers,
        body: try JSONEncoder().encode(SuccessorRequest(nonce: question))))
    try check(answer, digest: sha256Hex(answer.body), nonce, daemonPub)
    guard let proofs = try? JSONDecoder().decode(SuccessorAnswer.self, from: answer.body).proofs
    else { throw DaemonError.unreadable }
    return proofs.contains(
      try successorProof(secret, nonce: question, daemonKeyHash: keyHash))
  }

  private static let json = ["Content-Type": "application/json"]

  func get<A: Decodable>(_ path: String, as type: A.Type = A.self) async throws -> A {
    try read(await send("GET", path))
  }

  func call<A: Decodable>(
    _ method: String, _ path: String, _ body: some Encodable, as type: A.Type = A.self
  ) async throws -> A {
    try read(await send(method, path, bytes(body, for: method, path), mutation: true))
  }

  /// The daemon keeps a digest of each operation, so a repeat has to be the same bytes, also after the app was started
  /// again. Without sorted keys their order changes with each start.
  static func bytes(_ body: some Encodable) throws -> Data {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    return try encoder.encode(body)
  }

  /// The same without what this daemon does not know yet.
  func bytes(_ body: some Encodable, for method: String, _ path: String) throws -> Data {
    let whole = try Self.bytes(body)
    guard spoken.lacksSomething(of: method, path) else { return whole }
    return try Self.bytes(
      spoken.fit(method, path, JSONDecoder().decode(JSONObject.self, from: whole)))
  }

  private func read<A: Decodable>(_ data: Data) throws -> A {
    do { return try JSONDecoder().decode(A.self, from: data) } catch {
      throw DaemonError.unreadable
    }
  }

  func send(
    _ method: String, _ path: String, _ body: Data = Data(), type: String = "application/json",
    mutation: Bool = false
  ) async throws -> Data {
    let (request, nonce) = try signed(
      method, spoken.fit(method, path), body, type: type, mutation: mutation)
    let answer = try await transport.send(request)
    try check(answer, digest: sha256Hex(answer.body), nonce)
    return answer.body
  }

  /// The bytes go to the file as they come. They count only when this returns, which gives their digest. A file that has
  /// some already asks for the rest, and the host signs for the whole.
  func fetch(_ path: String, to file: BodyFile, atMost limit: Int?) async throws -> Sha256 {
    var (request, nonce) = try signed(
      "GET", spoken.fit("GET", path), Data(), mutation: false)
    try file.limit(to: limit)
    request.largestAnswer = limit
    if file.size > 0 { request.headers["Range"] = "bytes=\(file.size)-" }
    let answer = try await transport.fetch(request, to: file)
    let digest = answer.isGood ? try file.finish() : sha256Hex(answer.body)
    try check(answer, digest: digest, nonce)
    return digest
  }

  /// Throws unless it is a good answer that the pinned key signed.
  func check(_ answer: WireAnswer, digest: String, _ nonce: String) throws {
    do { try Self.check(answer, digest: digest, nonce, daemonPub) } catch DaemonError.unsigned(
      let error)
    {
      // A time from before the daemon's start is refused in the same way. Then the clocks agree, and the next try is
      // good.
      if error.code == .unauthenticated, case .integer(let time)? = error.details?["now"] {
        let seconds = Int(time) / 1000 - now().millis / 1000
        if abs(seconds) > 60 { throw DaemonError.clock(seconds) }
      }
      throw DaemonError.unsigned(error)
    }
  }

  /// Throws unless it is a good answer that this key signed.
  private static func check(
    _ answer: WireAnswer, digest: String, _ nonce: String, _ daemonPub: String
  ) throws {
    let genuine = verifySignature(
      Wire.answer(nonce: nonce, status: answer.status, bodyDigest: digest),
      answer.headers["x-xinu-daemon-sig"] ?? "", daemonPub)
    if answer.isGood {
      guard genuine else { throw DaemonError.notVerified }
      return
    }
    guard let error = try? JSONDecoder().decode(ErrorBody.self, from: answer.body) else {
      throw (502...504).contains(answer.status) ? DaemonError.down : DaemonError.notVerified
    }
    throw genuine ? DaemonError.refused(error) : DaemonError.unsigned(error)
  }

  func signed(
    _ method: String, _ path: String, _ body: Data, type: String = "application/json",
    mutation: Bool
  ) throws -> (WireRequest, nonce: String) {
    try signed(
      method, path, .data(body), digest: sha256Hex(body), type: body.isEmpty ? nil : type,
      mutation: mutation)
  }

  func signed(
    _ method: String, _ path: String, _ body: WireBody, digest: String, type: String?,
    mutation: Bool
  ) throws -> (WireRequest, nonce: String) {
    let nonce = Wire.nonce()
    let time = now().millis
    let path = Self.prefix + (tryOut.map { "/try/on/\($0)" } ?? "") + path
    let text = Wire.request(
      method: method, path: path, bodyDigest: digest, time: time, nonce: nonce,
      deviceId: deviceId, epoch: mutation ? epoch : nil)
    var headers = [
      "X-Xinu-Device": deviceId, "X-Xinu-Time": String(time), "X-Xinu-Nonce": nonce,
      "X-Xinu-Body": digest, "X-Xinu-Sig": try signer.sign(Data(text.utf8)),
    ]
    if let type { headers["Content-Type"] = type }
    if mutation, let epoch { headers["X-Xinu-Epoch"] = String(epoch) }
    return (WireRequest(method: method, path: path, headers: headers, body: body), nonce)
  }

  /// The daemon's word that this device was revoked, as it signs each such line of the ledger. A call over the link is
  /// closed with it, since the device gets no request through any more.
  func isGone(_ word: String) -> Bool {
    let body: JSONObject = [
      "v": .integer(1), "kind": .string("device"), "id": .string(deviceId), "refs": .array([]),
    ]
    guard let text = try? canonicalJson(.object(body)) else { return false }
    return verifySignature(text, word, daemonPub)
  }

  /// Opens the stream, or another line: the daemon's challenge, then this device's signature over it and the cursor.
  func stream(
    _ path: String = "/stream", epoch: Int, after: Int, speaking range: ProtocolRange = .own
  ) async throws -> any Socket {
    let (request, nonce) = try signed("GET", path, Data(), mutation: false)
    let socket = try await transport.open(request)
    // A wait on a socket ends only when that is closed, also for a caller that was cancelled.
    return try await withTaskCancellationHandler {
      try await prove(socket, nonce, epoch: epoch, after: after, speaking: range)
    } onCancel: {
      socket.close()
    }
  }

  private func prove(
    _ socket: any Socket, _ nonce: String, epoch: Int, after: Int, speaking range: ProtocolRange
  ) async throws -> any Socket {
    do {
      let frame = try JSONDecoder().decode(
        StreamChallenge.self, from: Data(try await socket.receive().utf8))
      let proof = Wire.answer(nonce: nonce, status: 101, bodyDigest: sha256Hex(Data()))
      guard verifySignature(proof, socket.header("x-xinu-daemon-sig") ?? "", daemonPub) else {
        throw DaemonError.notVerified
      }
      let text = Wire.stream(
        challenge: frame.challenge, epoch: epoch, after: after, protocol: range)
      let hello = StreamHello(
        epoch: epoch, after: after, protocol: range, signature: try signer.sign(Data(text.utf8)))
      try await socket.send(String(decoding: JSONEncoder().encode(hello), as: UTF8.self))
      return socket
    } catch {
      socket.close()
      throw error
    }
  }
}
