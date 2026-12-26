// Listens on this device's own address and writes down whatever arrives: the witness inside the app. What leaves the
// device is seen by the capture outside it.
import Foundation
import Network

final class Listener: @unchecked Sendable {
  /// 47310 the web, 47311 and 47313 peer connections (UDP), 47312 the same over TCP.
  static let tcp: [UInt16] = [47310, 47312]
  static let udp: [UInt16] = [47310, 47311, 47313]
  private let queue = DispatchQueue(label: "listener")
  private var open: [NWListener] = []
  private var arrived: [String] = []
  private(set) var failed: [String] = []

  func start() {
    for port in Self.tcp { listen(.tcp, "tcp", port) }
    for port in Self.udp { listen(.udp, "udp", port) }
  }

  private func listen(_ how: NWParameters, _ kind: String, _ port: UInt16) {
    guard let number = NWEndpoint.Port(rawValue: port) else { return }
    how.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: number)
    how.allowLocalEndpointReuse = true
    do {
      let one = try NWListener(using: how)
      one.newConnectionHandler = { [weak self] connection in self?.take(connection, kind, port) }
      one.stateUpdateHandler = { [weak self] state in
        if case .failed(let error) = state { self?.failed.append("\(kind) \(port) \(error)") }
      }
      one.start(queue: queue)
      open.append(one)
    } catch { failed.append("\(kind) \(port) \(error)") }
  }

  private func take(_ connection: NWConnection, _ kind: String, _ port: UInt16) {
    connection.start(queue: queue)
    connection.receive(minimumIncompleteLength: 1, maximumLength: 8192) {
      [weak self] data, _, _, _ in
      guard let self else { return }
      let text = String(decoding: data ?? Data(), as: UTF8.self)
      let line =
        port == 47310 && kind == "tcp"
        ? String((data?.first == 0x16 ? "sealed" : text.prefix { !$0.isNewline }).prefix(200))
        : "\(data?.count ?? 0) bytes"
      // The sender's port tells a packet that an earlier page sends again from one of this page.
      var from = "?"
      if case .hostPort(_, let sender) = connection.endpoint { from = "\(sender.rawValue)" }
      self.arrived.append("\(kind) \(port) \(line) from \(from)")
      guard kind == "tcp", port == 47310 else {
        connection.cancel()
        return
      }
      let kept = line.contains("/keep/")
      let away = line.contains("attachment") || line.contains("a.bin")
      let body = kept ? line : "x"
      let head = [
        "HTTP/1.1 200 OK", "Content-Length: \(body.utf8.count)", "Access-Control-Allow-Origin: *",
        "Content-Type: \(away ? "application/octet-stream" : "text/html")",
        kept ? "Cache-Control: max-age=99999" : "Cache-Control: no-store", "Connection: close",
      ]
      let all = (head + (away ? ["Content-Disposition: attachment; filename=a.bin"] : [])).joined(
        separator: "\r\n")
      connection.send(
        content: Data("\(all)\r\n\r\n\(body)".utf8),
        completion: .contentProcessed { _ in connection.cancel() })
    }
  }

  func take() -> [String] {
    queue.sync {
      defer { arrived = [] }
      return arrived
    }
  }
}
