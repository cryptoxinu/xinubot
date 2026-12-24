import Foundation
import Network
import Synchronization

/// The way back from the page of a service that only knows addresses on the owner's own device (rule 9). It takes one
/// request with the state it waits for, sends the browser on to the app, and is closed. Nothing outside of this device
/// can reach it, and nothing of it is written down.
final class Loopback: Sendable {
  /// The same three as in the daemon, because some services want to know them beforehand.
  static let ports: [UInt16] = [49391, 51873, 60217]
  private static let largest = 16_384

  var port: UInt16 { held.withLock(\.port) }
  private let queue = DispatchQueue(label: "connections.loopback")
  private let held = Mutex(Held())

  private struct Held {
    var listener: NWListener?
    var port: UInt16 = 0
    var state: String?
    var home: URL?
    var answer: SignInReturn?
    var isClosed = false
  }

  /// Open on the first of the ports that is free, or nil. A test gives 0, for any that is free.
  static func open(on ports: [UInt16] = ports) async -> Loopback? {
    for port in ports {
      let way = Loopback()
      if await way.listen(on: port) { return way }
    }
    return nil
  }

  /// The system closes the listener of an app that it put to sleep. The service knows one address, so it is the same
  /// port again, and an answer that came already stays.
  func reopen() async {
    let (old, port) = held.withLock { ($0.listener, $0.port) }
    old?.cancel()
    for _ in 0..<Self.tries {
      if held.withLock({ $0.isClosed || $0.answer != nil }) { return }
      if await listen(on: port) { return }
      // The old one may be a moment in giving the port back.
      try? await Task.sleep(for: Self.betweenTries)
    }
  }
  /// What the system does to an app that waits. Only a test asks for it.
  func sleep() { held.withLock(\.listener)?.cancel() }
  private static let tries = 40
  private static let betweenTries: Duration = .milliseconds(50)

  private func listen(on port: UInt16) async -> Bool {
    guard let place = NWEndpoint.Port(rawValue: port) else { return false }
    let ways = NWParameters.tcp
    ways.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: place)
    ways.allowLocalEndpointReuse = true
    guard let listener = try? NWListener(using: ways) else { return false }
    let isOpen = await withCheckedContinuation { (done: CheckedContinuation<Bool, Never>) in
      let isAnswered = Mutex(false)
      let say = { @Sendable (isOpen: Bool) in
        let isFirst = isAnswered.withLock { was in
          defer { was = true }
          return !was
        }
        if isFirst { done.resume(returning: isOpen) }
      }
      listener.stateUpdateHandler = { state in
        switch state {
        case .ready: say(true)
        case .failed, .cancelled, .waiting: say(false)
        default: break
        }
      }
      listener.newConnectionHandler = { [weak self] in self?.take($0) }
      listener.start(queue: queue)
    }
    let isWanted =
      isOpen
      && held.withLock { held in
        if held.isClosed { return false }
        (held.listener, held.port) = (listener, listener.port?.rawValue ?? port)
        return true
      }
    if !isWanted { listener.cancel() }
    return isWanted
  }

  /// Only an answer with this state counts. `home` brings the browser back to the app.
  func expect(_ state: String, home: URL) {
    held.withLock { ($0.state, $0.home) = (state, home) }
  }

  var answer: SignInReturn? { held.withLock(\.answer) }

  func close() {
    held.withLock { held in
      held.isClosed = true
      return held.listener
    }?.cancel()
  }

  private func take(_ connection: NWConnection) {
    connection.start(queue: queue)
    read(connection, Data())
  }

  private func read(_ connection: NWConnection, _ before: Data) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: Self.largest) {
      [weak self] data, _, isEnd, error in
      guard let self else { return connection.cancel() }
      let all = before + (data ?? Data())
      if let end = all.firstRange(of: Data("\r\n".utf8)) {
        reply(connection, to: String(decoding: all[..<end.lowerBound], as: UTF8.self))
      } else if isEnd || error != nil || all.count >= Self.largest {
        connection.cancel()
      } else {
        read(connection, all)
      }
    }
  }

  private func reply(_ connection: NWConnection, to line: String) {
    let parts = line.split(separator: " ")
    let asked = parts.count == 3 && parts[0] == "GET" ? URL(string: "http://x" + parts[1]) : nil
    let home = asked.flatMap(SignInReturn.init(at:)).flatMap { found in
      held.withLock { held -> URL? in
        guard held.answer == nil, found.state == held.state else { return nil }
        held.answer = found
        return held.home
      }
    }
    let page = home.map { "<a href=\"\($0.absoluteString)\">Back to Xinu Bot</a>" } ?? ""
    let head =
      home.map { "HTTP/1.1 302 Found\r\nLocation: \($0.absoluteString)\r\n" }
      ?? "HTTP/1.1 404 Not Found\r\n"
    let words =
      head
      + "Content-Type: text/html; charset=utf-8\r\nContent-Length: \(page.utf8.count)\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n"
      + page
    connection.send(
      content: Data(words.utf8), isComplete: true,
      completion: .contentProcessed { _ in connection.cancel() })
  }
}

/// All that the app reads of the address it comes back with (rule 6).
struct SignInReturn: Sendable, Equatable {
  let state: String
  var code: String?
  var iss: String?
  var error: String?

  /// Nil when nothing in it answers a sign-in.
  init?(at url: URL) {
    let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
    // The form of a query writes a space as "+".
    let value = { (name: String) in
      items.first { $0.name == name }?.value?.replacingOccurrences(of: "+", with: " ")
    }
    let raw = { (name: String) in items.first { $0.name == name }?.value }
    guard let state = raw("state") else { return nil }
    self.state = state
    code = raw("code")
    iss = raw("iss")
    error = value("error").map { error in
      String(
        ([error] + [value("error_description")].compactMap(\.self)).joined(separator: " ")
          .prefix(Self.longest))
    }
    if code == nil, error == nil { return nil }
  }

  private static let longest = 2000
}
