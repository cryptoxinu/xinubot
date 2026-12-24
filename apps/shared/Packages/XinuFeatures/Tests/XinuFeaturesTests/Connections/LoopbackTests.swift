import Foundation
import Testing

@testable import XinuFeatures

/// The listener alone, on the real ports of this device. They are three, so the tests stand in line.
@Suite(.serialized) struct LoopbackTests {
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
    let open = try #require(await Loopback.open())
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
    let open = try #require(await Loopback.open())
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
    for port in Loopback.ports {
      let next = try #require(await Loopback.open())
      open.append(next)
      #expect(next.port == port)
    }
    #expect(await Loopback.open() == nil)
    open.removeFirst().close()
    var again: Loopback?
    try await eventually("the first is free") {
      again = await Loopback.open()
      return again != nil
    }
    #expect(again?.port == Loopback.ports[0])
    again?.close()
  }

  @Test func onlyAnAnswerIsRead() throws {
    let read = { (text: String) in SignInReturn(at: try #require(URL(string: text))) }
    #expect(try read("xinubot://signed-in?state=s&code=c&scope=mail")?.code == "c")
    #expect(try read("xinubot://signed-in?state=s") == nil)
    #expect(try read("xinubot://signed-in?code=c") == nil)
    #expect(try read("xinubot://signed-in") == nil)
    #expect(SignInReturn.cancelled("s").error == "access_denied")
  }
}
