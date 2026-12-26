import Darwin
import Foundation
import Synchronization
import Testing
import XinuProtocol

@testable import LinkCore
@testable import LinkProgram

/// A small server on this Mac that gives each path its own answer.
private final class SmallServer: Sendable {
  let port: UInt16
  let heads = Mutex<[String]>([])
  private let listener: SocketListener

  init(_ answers: [String: String]) throws {
    port = freePort()
    let descriptor = socket(AF_INET, SOCK_STREAM, 0)
    var address = sockaddr_in()
    address.sin_family = sa_family_t(AF_INET)
    address.sin_addr.s_addr = INADDR_LOOPBACK.bigEndian
    address.sin_port = port.bigEndian
    let isBound = withUnsafePointer(to: &address) { pointer in
      pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
        bind(descriptor, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) == 0
      }
    }
    guard isBound else { throw LinkError.cut }
    listener = try SocketListener(descriptor)
    let listener = listener
    Task { [weak self] in
      while let caller = await listener.next() {
        Task { [weak self] in
          var head = Data()
          while head.range(of: Data("\r\n\r\n".utf8)) == nil {
            guard let piece = try? await caller.read(), !piece.isEmpty else { return }
            head += piece
          }
          let text = String(decoding: head, as: UTF8.self)
          self?.heads.withLock { $0.append(text) }
          let path = String(text.split(separator: " ")[1])
          try? await caller.write(Data((answers[path] ?? "HTTP/1.1 500 No\r\n\r\n").utf8))
          try? await caller.finish()
        }
      }
    }
  }
  func close() { listener.close() }
}

@Suite("relay.teller") struct TellerTests {
  private static func answer(_ status: String, _ body: String, _ more: String = "") -> String {
    "HTTP/1.1 \(status)\r\n\(more)Content-Length: \(body.utf8.count)\r\nConnection: close\r\n\r\n\(body)"
  }

  @Test("relay.teller: it follows no other address, reads no long answer, and knows both refusals")
  func answers() async throws {
    let month = #"{"month":"2026-12","bytes":7,"limit":1000}"#
    let server = try SmallServer([
      "/good": Self.answer("200 OK", month),
      "/elsewhere": Self.answer("302 Found", "", "Location: /good\r\n"),
      "/same": Self.answer("307 Temporary Redirect", "", "Location: /good\r\n"),
      "/unknown": Self.answer("403 Forbidden", ""),
      "/untimely": Self.answer("409 Conflict", ""),
      "/long": Self.answer("200 OK", month + String(repeating: " ", count: 5000)),
      "/words": Self.answer("200 OK", "well"),
    ])
    defer { server.close() }
    let teller = HttpsTeller()
    func tell(_ path: String) async throws -> RelayList.Answer? {
      let url = try #require(URL(string: "http://127.0.0.1:\(server.port)\(path)"))
      return await teller.tell(
        RelayList.Request(url: url, host: "a host", signature: "signed", body: Data("{}".utf8)))
    }
    #expect(
      try await tell("/good") == .taken(LinkMonth(month: "2026-12", bytes: 7, limit: 1000)))
    let head = try #require(server.heads.withLock { $0.first }).lowercased()
    #expect(head.hasPrefix("post /good "))
    #expect(head.contains("x-xinu-host: a host") && head.contains("x-xinu-signature: signed"))
    for path in ["/elsewhere", "/same", "/long", "/words", "/none"] {
      #expect(try await tell(path) == nil, "\(path)")
    }
    #expect(server.heads.withLock { $0.count { $0.contains(" /good ") } } == 1)
    #expect(try await tell("/unknown") == .refused)
    #expect(try await tell("/untimely") == .untimely)
  }
}
