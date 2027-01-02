import Foundation
import Testing

@testable import XinuFeatures

/// The listener alone, on ports of this device that nobody else has: other tests and apps may hold the real three.
@Suite struct LoopbackTests {
  private static let home = URL(string: "xinubot://signed-in")!

  private final class Stays: NSObject, URLSessionTaskDelegate {
    func urlSession(
      _ session: URLSession, task: URLSessionTask,
      willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest
    ) async -> URLRequest? { nil }
  }

  private func get(_ port: UInt16, _ query: String, method: String = "GET") async throws
    -> HTTPURLResponse
  {
    let session = URLSession(configuration: .ephemeral, delegate: Stays(), delegateQueue: nil)
    defer { session.finishTasksAndInvalidate() }
    var request = URLRequest(url: try #require(URL(string: "http://127.0.0.1:\(port)/?\(query)")))
    request.httpMethod = method
    let (_, answer) = try await session.data(for: request)
    return try #require(answer as? HTTPURLResponse)
  }

  @Test func itTakesOneAnswerWithTheRightState() async throws {
    let open = try #require(await Loopback.open(on: [0]))
    defer { open.close() }
    open.expect("right", home: Self.home)
    #expect(try await get(open.port, "state=wrong&code=x").statusCode == 404)
    #expect(try await get(open.port, "code=x").statusCode == 404)
    #expect(try await get(open.port, "state=right&code=x", method: "POST").statusCode == 404)
    #expect(open.answer == nil)

    let answer = try await get(open.port, "state=right&code=4%2F0A&iss=https%3A%2F%2Fid.example")
    #expect(answer.statusCode == 302)
    #expect(answer.value(forHTTPHeaderField: "Location") == "xinubot://signed-in")
    #expect(open.answer?.code == "4/0A")
    #expect(open.answer?.iss == "https://id.example")
    // The first one counts, and nothing of it is ever sent on.
    #expect(try await get(open.port, "state=right&code=other").statusCode == 404)
    #expect(open.answer?.code == "4/0A")
  }

  @Test func aRefusalKeepsWhatTheServiceSaid() async throws {
    let open = try #require(await Loopback.open(on: [0]))
    defer { open.close() }
    open.expect("s", home: Self.home)
    _ = try await get(open.port, "state=s&error=access_denied&error_description=AADSTS65004%3A+no")
    #expect(open.answer?.error == "access_denied AADSTS65004: no")
    #expect(open.answer?.code == nil)
  }

  /// Two apps on one Mac, then a third, and after them nobody. A port is free again as soon as it is closed.
  @Test func thePortsAreTakenInOrderAndComeBack() async throws {
    var open: [Loopback] = []
    defer { for one in open { one.close() } }
    for _ in Loopback.ports { open.append(try #require(await Loopback.open(on: [0]))) }
    let ports = open.map(\.port)
    #expect(Set(ports).count == 3)
    #expect(await Loopback.open(on: ports) == nil)
    // Only one is free at a time, so a listener that finds the others taken goes on to it.
    var later: [Loopback] = []
    defer { for one in later { one.close() } }
    for port in ports.reversed() {
      open.removeLast().close()
      var again: Loopback?
      try await eventually("\(port) is free") {
        again = await Loopback.open(on: ports)
        return again != nil
      }
      #expect(again?.port == port)
      if let again { later.append(again) }
    }
  }

  @Test func onlyAnAnswerIsRead() throws {
    let read = { (text: String) in SignInReturn(at: try #require(URL(string: text))) }
    #expect(try read("xinubot://signed-in?state=s&code=c&scope=mail")?.code == "c")
    #expect(try read("xinubot://signed-in?state=s") == nil)
    #expect(try read("xinubot://signed-in?code=c") == nil)
    #expect(try read("xinubot://signed-in") == nil)
  }

  /// The system closes the listener of an app that waits behind another one, where the owner looks for a code.
  @Test func anAppThatComesBackListensOnTheSamePort() async throws {
    let open = try #require(await Loopback.open(on: [0]))
    defer { open.close() }
    open.expect("right", home: Self.home)
    let port = open.port
    open.sleep()
    try await eventually("nobody listens") { (try? await get(port, "state=wrong")) == nil }
    await open.reopen()
    #expect(open.port == port)
    #expect(try await get(port, "state=wrong&code=x").statusCode == 404)
    #expect(try await get(port, "state=right&code=c").statusCode == 302)
    // An answer that came is kept, and a way that was closed stays so.
    await open.reopen()
    #expect(open.answer?.code == "c")
    open.close()
    await open.reopen()
    try await eventually("it is closed") { (try? await get(port, "state=right&code=c")) == nil }
  }
}
