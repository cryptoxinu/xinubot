import CryptoKit
import Foundation
import LinkCore
import XinuSync

/// HTTP/1.1 on a stream of the link: one request, one answer (R-350, point 2).
struct HttpStream: Sendable {
  /// The name under which the daemon takes what comes over the link.
  static let host = "xinu"
  private static let longestHead = 64 * 1024
  /// The largest file and room for what is around it.
  private static let longestBody = 64 * 1024 * 1024

  let stream: any ByteStream
  /// Everything of this stream that moved. One time for both directions: a long upload hears nothing until its end.
  let pulse: Pulse

  struct Head: Equatable {
    var status: Int
    /// Names in lower case.
    var headers: [String: String]
  }

  func read() async throws -> Data {
    let piece = try await stream.read()
    pulse.beat()
    return piece
  }
  func write(_ data: Data) async throws {
    try await stream.write(data)
    pulse.beat()
  }

  /// Does the work for as long as anything of it moves. After so long without that the stream ends with `noAnswer`.
  func watched<T: Sendable>(
    _ patience: Duration, _ clock: any Clock<Duration>, _ work: () async throws -> T
  ) async throws -> T {
    let isDead = Once<Bool>()
    let watch = Task { [pulse, stream] in
      await pulse.still(for: patience, looks: 10, clock)
      guard !Task.isCancelled, isDead.set(true) else { return }
      stream.abort(.cut)
    }
    defer { watch.cancel() }
    do { return try await work() } catch {
      throw isDead.value == true ? LinkError.noAnswer : error
    }
  }

  /// The body of a good answer goes to the file, where there is one.
  func exchange(_ request: WireRequest, to file: BodyFile? = nil) async throws -> WireAnswer {
    var headers = request.headers
    headers["Connection"] = "close"
    if !request.body.isEmpty || request.method != "GET" {
      headers["Content-Length"] = String(request.body.count)
    }
    let head = try Self.head(request, headers)
    // The daemon may refuse a large body before all of it is there.
    let sending = Task {
      try await write(head)
      var sent = 0
      try await request.body.pieces(of: LinkLimits.piece) { piece in
        try await write(piece)
        sent += piece.count
        request.sent?(sent)
      }
    }
    defer { sending.cancel() }
    var input = Input(self)
    while true {
      let head = try await input.head()
      if (100..<200).contains(head.status) { continue }
      var body = Data()
      let kept = (200..<300).contains(head.status) ? file : nil
      kept?.begins(head.status)
      let most = request.largestAnswer ?? .max
      if let size = head.headers["content-length"].flatMap(Int.init) {
        try kept?.expectBody(size, status: head.status)
        if size > most { throw AnswerTooLarge(size: size) }
      }
      // One without its size in the head ends at the byte that is one too many.
      var size = 0
      try await input.body(head, of: request.method, atMost: Self.longestBody) { piece in
        size += piece.count
        if size > most { throw AnswerTooLarge(size: size) }
        if let kept { try kept.write(piece) } else { body += piece }
      }
      return WireAnswer(status: head.status, headers: head.headers, body: body)
    }
  }

  static func head(_ request: WireRequest, _ headers: [String: String]) throws -> Data {
    var lines = ["\(request.method) \(request.path) HTTP/1.1", "Host: \(host)"]
    lines += headers.sorted { $0.key < $1.key }.map { "\($0): \($1)" }
    // A line end in a value would begin a request of its own.
    guard lines.allSatisfy({ $0.utf8.allSatisfy { $0 >= 32 && $0 < 127 } }) else {
      throw LinkError.cut
    }
    return Data((lines.joined(separator: "\r\n") + "\r\n\r\n").utf8)
  }

  static func parse(_ text: String) throws -> Head {
    var lines = text.components(separatedBy: "\r\n")
    let first = lines.removeFirst().split(separator: " ", maxSplits: 2)
    guard first.count >= 2, first[0] == "HTTP/1.1", let status = Int(first[1]),
      (100..<600).contains(status)
    else { throw LinkError.cut }
    var headers: [String: String] = [:]
    for line in lines where !line.isEmpty {
      guard let colon = line.firstIndex(of: ":") else { throw LinkError.cut }
      headers[line[..<colon].lowercased()] =
        line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
    }
    return Head(status: status, headers: headers)
  }

  /// What has come and was not used yet.
  struct Input {
    private let from: HttpStream
    private(set) var rest = Data()

    init(_ from: HttpStream) { self.from = from }

    private mutating func more() async throws {
      let piece = try await from.read()
      guard !piece.isEmpty else { throw LinkError.cut }
      rest += piece
    }

    private mutating func line(_ end: String, atMost limit: Int) async throws -> String {
      while true {
        if let end = rest.range(of: Data(end.utf8)) {
          defer { rest = Data(rest[end.upperBound...]) }
          return String(decoding: rest[..<end.lowerBound], as: UTF8.self)
        }
        guard rest.count <= limit else { throw LinkError.cut }
        try await more()
      }
    }

    mutating func head() async throws -> Head {
      try HttpStream.parse(await line("\r\n\r\n", atMost: HttpStream.longestHead))
    }

    mutating func take(_ count: Int) async throws -> Data {
      while rest.count < count { try await more() }
      defer { rest = Data(rest.dropFirst(count)) }
      return Data(rest.prefix(count))
    }

    mutating func body(
      _ head: Head, of method: String, atMost limit: Int, _ take: (Data) throws -> Void
    ) async throws {
      if method == "HEAD" || head.status == 204 || head.status == 304 { return }
      if head.headers["transfer-encoding"]?.lowercased() == "chunked" {
        var room = limit
        while true {
          let size = try await line("\r\n", atMost: 1024).prefix { $0 != ";" }
          guard let count = Int(size, radix: 16), (0...room).contains(count) else {
            throw LinkError.cut
          }
          if count == 0 {
            while try await !line("\r\n", atMost: 1024).isEmpty {}
            return
          }
          room -= count
          try await pass(count, take)
          guard try await self.take(2) == Data("\r\n".utf8) else { throw LinkError.cut }
        }
      }
      // An answer without its length could not be told from one that was cut off.
      guard let length = head.headers["content-length"].flatMap(Int.init),
        (0...limit).contains(length)
      else { throw LinkError.cut }
      try await pass(length, take)
    }

    /// As it comes, one piece at a time.
    private mutating func pass(_ count: Int, _ take: (Data) throws -> Void) async throws {
      var left = count
      while left > 0 {
        if rest.isEmpty { try await more() }
        let piece = Data(rest.prefix(left))
        try take(piece)
        left -= piece.count
        rest = Data(rest.dropFirst(piece.count))
      }
    }
  }
}

/// One WebSocket on one stream of the link (RFC 6455, the client's side, without extensions).
final class LinkSocket: Socket {
  /// As the daemon's own limit for a frame of its stream.
  private static let longest = 8 * 1024 * 1024
  private static let guid = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

  private let http: HttpStream
  private let head: HttpStream.Head
  private let input: Reading
  /// One frame after the other.
  private let turn = Slots(1)
  /// Why a stream broke off, where the connection knows.
  private let reason: @Sendable (any Error) async -> any Error

  private actor Reading {
    private var input: HttpStream.Input
    init(_ input: HttpStream.Input) { self.input = input }

    struct Frame {
      var isLast: Bool
      var code: UInt8
      var data: Data
    }

    /// The caller asks for one frame at a time.
    func frame() async throws -> Frame {
      var input = input
      defer { self.input = input }
      let start = [UInt8](try await input.take(2))
      let code = start[0] & 15
      var count = UInt64(start[1] & 127)
      // Reserved bits are of extensions that nobody asked for, and a server never masks.
      guard start[0] & 0x70 == 0, start[1] & 0x80 == 0 else { throw LinkError.cut }
      if count >= 126 {
        guard code < 8 else { throw LinkError.cut }
        let size = try await input.take(count == 126 ? 2 : 8)
        count = size.reduce(UInt64(0)) { $0 << 8 | UInt64($1) }
      }
      guard count <= UInt64(LinkSocket.longest) else { throw LinkError.cut }
      return Frame(
        isLast: start[0] & 0x80 != 0, code: code, data: try await input.take(Int(count)))
    }
  }

  private init(
    _ http: HttpStream, _ head: HttpStream.Head, _ input: HttpStream.Input,
    reason: @escaping @Sendable (any Error) async -> any Error
  ) {
    self.http = http
    self.head = head
    self.reason = reason
    self.input = Reading(input)
  }

  /// Silence on the open stream is the engine's to judge. It knows how often the daemon speaks.
  static func open(
    _ http: HttpStream, _ request: WireRequest,
    reason: @escaping @Sendable (any Error) async -> any Error
  ) async throws -> LinkSocket {
    let key = Data((0..<16).map { _ in UInt8.random(in: .min ... .max) }).base64EncodedString()
    let headers = request.headers.merging([
      "Connection": "Upgrade", "Upgrade": "websocket", "Sec-WebSocket-Version": "13",
      "Sec-WebSocket-Key": key,
    ]) { $1 }
    try await http.write(HttpStream.head(request, headers))
    var input = HttpStream.Input(http)
    let head = try await input.head()
    let proof = Data(Insecure.SHA1.hash(data: Data((key + guid).utf8))).base64EncodedString()
    guard head.status == 101, head.headers["sec-websocket-accept"] == proof else {
      throw TransportError.hostSilent
    }
    return LinkSocket(http, head, input, reason: reason)
  }

  func header(_ name: String) -> String? { head.headers[name.lowercased()] }

  func send(_ text: String) async throws {
    do { try await send(1, Data(text.utf8)) } catch { throw await reason(error) }
  }

  func receive() async throws -> String {
    switch try await next() {
    case .text(let text): text
    case .bytes(let data): String(decoding: data, as: UTF8.self)
    }
  }

  func next() async throws -> SocketMessage {
    do {
      var whole = Data()
      var hasBegun = false
      var isText = true
      while true {
        let frame = try await input.frame()
        switch frame.code {
        case 0, 1, 2:
          guard (frame.code == 0) == hasBegun, whole.count + frame.data.count <= Self.longest
          else { throw LinkError.cut }
          if !hasBegun { isText = frame.code == 1 }
          whole += frame.data
          hasBegun = true
          if frame.isLast {
            return isText ? .text(String(decoding: whole, as: UTF8.self)) : .bytes(whole)
          }
        case 8:
          let code = frame.data.prefix(2).reduce(0) { $0 << 8 | Int($1) }
          http.stream.abort(.done)
          throw TransportError.closed(frame.data.count < 2 ? 1005 : code)
        case 9: try await send(10, frame.data)
        case 10: break
        default: throw LinkError.cut
        }
      }
    } catch let error as TransportError {
      throw error
    } catch {
      throw await reason(error)
    }
  }

  func close() { http.stream.abort(.done) }

  static func frame(_ code: UInt8, _ data: Data, mask: [UInt8]) -> Data {
    var frame = Data([0x80 | code])
    switch data.count {
    case ..<126: frame.append(0x80 | UInt8(data.count))
    case ..<65_536: frame += [0x80 | 126, UInt8(data.count >> 8), UInt8(data.count & 255)]
    default:
      frame.append(0x80 | 127)
      frame += (0..<8).reversed().map { UInt8(truncatingIfNeeded: data.count >> ($0 * 8)) }
    }
    frame += mask
    frame += data.enumerated().map { $1 ^ mask[$0 & 3] }
    return frame
  }

  private func send(_ code: UInt8, _ data: Data) async throws {
    let mask = (0..<4).map { _ in UInt8.random(in: .min ... .max) }
    let frame = Self.frame(code, data, mask: mask)
    try await turn.take()
    defer { turn.give() }
    try await http.write(frame)
  }
}
