import CFNetwork
import CryptoKit
import Foundation

/// HTTP/1.1 over one stream: one request, one answer with a stated length.
public struct Http: Sendable {
  let way: any Way
  let host: String
  let key = P256.Signing.PrivateKey()
  public init(_ way: any Way, host: String = "localhost") { self.way = way; self.host = host }

  func head(_ method: String, _ path: String, _ headers: [String: String]) -> Data {
    let lines = ["\(method) \(path) HTTP/1.1", "Host: \(host)"] + headers.map { "\($0): \($1)" }
    return Data((lines.joined(separator: "\r\n") + "\r\n\r\n").utf8)
  }
  func signature(_ method: String, _ path: String, _ body: Data) throws -> [String: String] {
    let time = String(Int(Date().timeIntervalSince1970 * 1000)), nonce = UUID().uuidString
    let digest = SHA256.hash(data: body).map { String(format: "%02x", $0) }.joined()
    let text = [method, path, digest, time, nonce].joined(separator: "\n")
    return [
      "X-Key": key.publicKey.derRepresentation.base64EncodedString(), "X-Time": time, "X-Nonce": nonce,
      "X-Sig": try key.signature(for: Data(text.utf8)).derRepresentation.base64EncodedString(),
    ]
  }
  static func readHead(_ s: any ByteStream) async throws -> (CFHTTPMessage, Data) {
    let m = CFHTTPMessageCreateEmpty(nil, false).takeRetainedValue()
    var got = Data()
    while true {
      let d = try await s.read()
      if d.isEmpty { throw Failure("the stream ended in the head") }
      got += d
      if let end = got.range(of: Data("\r\n\r\n".utf8)) {
        let h = Array(got[..<end.upperBound])
        guard CFHTTPMessageAppendBytes(m, h, h.count), CFHTTPMessageIsHeaderComplete(m) else { throw Failure("bad head") }
        return (m, Data(got[end.upperBound...]))
      }
      if got.count > 16384 { throw Failure("head too long") }
    }
  }
  public func call(_ method: String, _ path: String, _ body: Data = Data(), firstByte: ((Date) -> Void)? = nil) async throws -> (Int, Data) {
    let s = try await way.open()
    defer { s.abort() }
    var h = try signature(method, path, body)
    h["Content-Length"] = String(body.count); h["Connection"] = "close"
    try await s.write(head(method, path, h))
    var at = 0
    while at < body.count { let n = min(256 * 1024, body.count - at); try await s.write(body.subdata(in: at..<(at + n))); at += n }
    var (m, rest) = try await Self.readHead(s)
    firstByte?(Date())
    guard let length = (CFHTTPMessageCopyHeaderFieldValue(m, "Content-Length" as CFString)?.takeRetainedValue() as String?).flatMap(Int.init)
    else { throw Failure("no length") }
    rest.reserveCapacity(length)
    while rest.count < length {
      let d = try await s.read()
      if d.isEmpty { throw Failure("cut off") }
      rest += d
    }
    return (CFHTTPMessageGetResponseStatusCode(m), rest)
  }
  public func socket(_ path: String) async throws -> WebSocket {
    let s = try await way.open()
    var h = try signature("GET", path, Data())
    let k = Data((0..<16).map { _ in UInt8.random(in: 0...255) }).base64EncodedString()
    h["Upgrade"] = "websocket"; h["Connection"] = "Upgrade"; h["Sec-WebSocket-Key"] = k; h["Sec-WebSocket-Version"] = "13"
    try await s.write(head("GET", path, h))
    let (m, rest) = try await Self.readHead(s)
    guard CFHTTPMessageGetResponseStatusCode(m) == 101 else { s.abort(); throw Failure("no upgrade") }
    return WebSocket(s, rest)
  }
}

/// Text frames below 64 KB, which is all this trial needs.
public final class WebSocket: @unchecked Sendable {
  let s: any ByteStream
  var buf: Data
  init(_ s: any ByteStream, _ rest: Data) { self.s = s; buf = Data(rest) }
  public func send(_ text: String) async throws {
    let b = Array(text.utf8), mask = (0..<4).map { _ in UInt8.random(in: 0...255) }
    var f: [UInt8] = [0x81]
    if b.count < 126 { f.append(0x80 | UInt8(b.count)) } else { f += [0x80 | 126, UInt8(b.count >> 8), UInt8(b.count & 255)] }
    f += mask; f += b.enumerated().map { $1 ^ mask[$0 & 3] }
    try await s.write(Data(f))
  }
  func need(_ n: Int) async throws {
    while buf.count < n { let d = try await s.read(); if d.isEmpty { throw Failure("closed") }; buf += d }
  }
  public func receive() async throws -> String {
    try await need(2)
    var n = Int(buf[buf.startIndex + 1] & 127), at = 2
    if n == 126 { try await need(4); n = Int(buf[buf.startIndex + 2]) << 8 | Int(buf[buf.startIndex + 3]); at = 4 }
    try await need(at + n)
    let t = String(decoding: buf[(buf.startIndex + at)..<(buf.startIndex + at + n)], as: UTF8.self)
    buf = Data(buf[(buf.startIndex + at + n)...])
    return t
  }
  public func close() { s.abort() }
}

public func usage() -> (cpuMs: Double, footprintMB: Double) {
  var r = rusage(); getrusage(RUSAGE_SELF, &r)
  let ms = Double(r.ru_utime.tv_sec + r.ru_stime.tv_sec) * 1000 + Double(r.ru_utime.tv_usec + r.ru_stime.tv_usec) / 1000
  var i = task_vm_info_data_t(); var c = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / 4)
  _ = withUnsafeMutablePointer(to: &i) { $0.withMemoryRebound(to: integer_t.self, capacity: Int(c)) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &c) } }
  return (ms, Double(i.phys_footprint) / 1048576)
}
