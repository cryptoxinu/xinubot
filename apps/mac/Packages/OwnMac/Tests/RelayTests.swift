import Darwin
import Foundation
import Testing

@testable import MacCore
@testable import OwnMac

/// The socket device of a guest, seen from inside: which ports answer, and a way to call them.
@MainActor private final class FakePorts: GuestPorts {
  var doors: [UInt32: @Sendable (Int32) -> Void] = [:]
  func listen(on port: UInt32, _ take: @escaping @Sendable (Int32) -> Void) { doors[port] = take }
}

@Suite("relay.only_one_port", .timeLimit(.minutes(2))) struct RelayTests {
  private let proxy: Listening
  private let relay: Relay

  init() throws {
    proxy = try Listening()
    relay = Relay(way: proxy.path, credential: ProxyCredential(username: "u", password: "p"))
  }

  /// A connection of the guest to the relay.
  private func call() -> Int32 {
    let ends = pair()
    relay.serve(ends.host)
    return ends.guest
  }

  @Test @MainActor func oneportOfTheHostAnswersAndLeadsToTheProxy() async throws {
    let ports = FakePorts()
    relay.attach(to: ports)
    #expect(Array(ports.doors.keys) == [3128])
    let ends = pair()
    ports.doors[3128]?(ends.host)
    let question = String(decoding: ProbePage.request, as: UTF8.self)
    say(question + "hello", to: ends.guest)
    let end = try #require(proxy.next())
    let head = proxy.head(of: end)
    #expect(head.contains("Proxy-Authorization: Basic dTpw\r\n"))
    #expect(relay.answered == 0, "nobody has answered yet")
    say("HTTP/1.1 200 OK\r\n\r\n", to: end)
    shutdown(end, SHUT_WR)
    #expect(everything(from: ends.guest) == "HTTP/1.1 200 OK\r\n\r\n")
    close(ends.guest)
    #expect(everything(from: end) == "hello", "what came with the first lines is handed on")
    #expect(relay.answered == 1)
    close(end)
  }

  /// Only the proxy's own page says that the whole way works.
  @Test(arguments: [
    ("GET http://prime.test/ HTTP/1.1", "407 Proxy Authentication Required", 0),
    ("GET http://prime.test/ HTTP/1.1", "503 Service Unavailable", 0),
    ("GET http://example.org/ HTTP/1.1", "200 OK", 0),
    ("CONNECT prime.test:443 HTTP/1.1", "200 OK", 0),
    ("GET http://prime.test/ HTTP/1.1", "200 OK", 1),
  ])
  func whatSaysThatTheWayIsOpen(_ asked: String, _ said: String, _ answered: Int) throws {
    let guest = call()
    say("\(asked)\r\nHost: x\r\n\r\n", to: guest)
    let end = try #require(proxy.next())
    _ = proxy.head(of: end)
    say("HTTP/1.1 \(said)\r\n\r\n", to: end)
    shutdown(end, SHUT_WR)
    #expect(everything(from: guest).hasPrefix("HTTP/1.1 \(said)"))
    #expect(relay.answered == answered)
    close(end)
    close(guest)
  }

  /// A socket hands over what has come so far, and that can be a part of the line.
  @Test(arguments: [("200 OK", 1), ("503 Service Unavailable", 0)])
  func anAnswerInPiecesSaysTheSame(_ said: String, _ answered: Int) throws {
    let guest = call()
    say(String(decoding: ProbePage.request, as: UTF8.self), to: guest)
    let end = try #require(proxy.next())
    _ = proxy.head(of: end)
    var piece = [UInt8](repeating: 0, count: 6)
    for part in ["HTTP/1", ".1 \(said.prefix(2))"] {
      say(part, to: end)
      // It has come out at the guest, so the relay has read it, and the rest is another read.
      #expect(recv(guest, &piece, part.utf8.count, MSG_WAITALL) == part.utf8.count)
      #expect(relay.answered == 0, "half a line says nothing")
    }
    let rest = "\(said.dropFirst(2))\r\n\r\n"
    say(rest, to: end)
    shutdown(end, SHUT_WR)
    #expect(everything(from: guest) == rest)
    #expect(relay.answered == answered)
    close(end)
    close(guest)
  }

  @Test func whatIsNoRequestReachesNobody() throws {
    for text in [
      "\0\0\0\u{1}garbage\r\n\r\n", "GET\r\n\r\n", "GET / HTTP/1.1\r\n folded: x\r\n\r\n",
    ] {
      let guest = call()
      say(text, to: guest)
      #expect(everything(from: guest) == "")
      close(guest)
    }
    #expect(proxy.next(within: 0) == nil)
  }

  @Test func withoutAProxyTheGuestGetsNothing() {
    for way in ["/nowhere/web.sock", "/" + String(repeating: "x", count: 200)] {
      let ends = pair()
      Relay(way: way, credential: ProxyCredential(username: "u", password: "p")).serve(ends.host)
      say("CONNECT example.org:443 HTTP/1.1\r\n\r\n", to: ends.guest)
      #expect(everything(from: ends.guest) == "")
      close(ends.guest)
    }
  }

  @Test func aPauseEndsWhatIsOpenAndNothingOpensItAgain() throws {
    let guest = call()
    say("CONNECT example.org:443 HTTP/1.1\r\n\r\n", to: guest)
    let end = try #require(proxy.next())
    _ = proxy.head(of: end)
    relay.close()
    #expect(everything(from: end) == "" && everything(from: guest) == "")
    close(end)
    close(guest)
    let later = call()
    say("CONNECT example.org:443 HTTP/1.1\r\n\r\n", to: later)
    #expect(everything(from: later) == "")
    close(later)
    #expect(proxy.next(within: 0) == nil)
  }
}

@Suite("relay.head") struct ProxyHeadTests {
  private let credential = ProxyCredential(username: "u", password: "p")

  private func asked(_ text: String) -> String? {
    ProxyHead.authorised(Data(text.utf8), by: credential).map {
      String(decoding: $0, as: UTF8.self)
    }
  }

  @Test func theCredentialIsOursAndNeverTheGuests() {
    let text =
      "GET http://example.org/ HTTP/1.1\r\nHost: example.org\r\nproxy-AUTHORIZATION: Basic eDp4\r\n"
      + "Proxy-Connection: keep-alive\r\nConnection: keep-alive\r\nAccept: */*\r\n\r\n"
    #expect(
      asked(text) == "GET http://example.org/ HTTP/1.1\r\nHost: example.org\r\nAccept: */*\r\n"
        + "Proxy-Authorization: Basic dTpw\r\nConnection: close\r\n\r\n")
  }

  @Test(arguments: [
    "GET / HTTP/1.1\r\nA: b\nProxy-Authorization: x\r\n\r\n", "GET / HTTP/1.1\r\nA b\r\n\r\n",
    "GET / HTTP/1.1\r\nProxy-Authorization : x\r\n\r\n", "GET  / HTTP/1.1\r\n\r\n",
    "GET / HTTP/2\r\n\r\n", "GET / HTTP/1.1\r\n: x\r\n\r\n", "GET / HTTP/1.1\r\n",
  ])
  func aLineThatCouldBeReadTwoWaysIsRefused(text: String) { #expect(asked(text) == nil) }

  @Test func theCredentialIsInNoText() {
    #expect(!"\(credential)".contains("p:") && !"\(credential)".contains("password"))
    #expect("\(credential)" == "the credential of this start")
    let order = Order.start(
      attempt: 1, folder: "/x", size: GuestSize(memoryMb: 1, cpus: 1), way: "/x",
      proxy: ProxyCredential(username: "u", password: "very-secret"), kit: nil)
    #expect(
      !"\(order)".contains("very-secret") && !String(reflecting: order).contains("very-secret"))
  }
}
