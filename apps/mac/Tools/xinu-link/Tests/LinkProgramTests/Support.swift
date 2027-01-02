import Darwin
import Foundation
import HelperCore
import Synchronization
import Testing
import XinuProtocol
import XinuSigning
import XinuSync

@testable import DaemonHost
@testable import LinkCore
@testable import XinuLink

func eventually(
  _ what: String, within limit: Duration = .seconds(60),
  isolation: isolated (any Actor)? = #isolation, _ isSo: () async throws -> Bool
) async throws {
  let start = ContinuousClock.now
  while try await !isSo() {
    guard start.duration(to: .now) < limit else {
      Issue.record("it did not happen: \(what)")
      throw CancellationError()
    }
    try await Task.sleep(for: .milliseconds(10))
  }
}

/// The program as it was built, beside the bundle of these tests.
/// Built on a removable volume it does not start here: it answers for itself, as in the app, and macOS holds it until
/// somebody allows it that volume.
let program: String = {
  var info = Dl_info()
  dladdr(#dsohandle, &info)
  var place = URL(filePath: String(cString: info.dli_fname))
  while place.pathExtension != "xctest" && place.path().count > 1 {
    place.deleteLastPathComponent()
  }
  return place.deletingLastPathComponent().appending(path: "xinu-link-alone").path(
    percentEncoded: false)
}()

/// Its sandbox as it is. When Xcode builds for tests it puts a shared package beside the program as a framework, which the
/// program of the app has inside. That one folder is opened then, and nothing else.
func plan(
  sockets: [String], data: URL, loopback: UInt16? = nil, more: [UInt16] = []
) -> LaunchPlan {
  let plan = LinkSandbox.plan(program: program, sockets: sockets, data: data, loopback: loopback)
  var arguments = plan.arguments
  for port in more {
    arguments[1] += "\n(allow network-outbound (remote tcp \"localhost:\(port)\"))"
  }
  let frameworks = URL(filePath: program).deletingLastPathComponent()
    .appending(path: "PackageFrameworks").resolvingSymlinksInPath().path(percentEncoded: false)
  let names = (try? FileManager.default.contentsOfDirectory(atPath: frameworks)) ?? []
  if names.contains(where: { $0.hasSuffix(".framework") }) {
    arguments[1] += "\n(allow file-read* (subpath \"\(frameworks)\"))"
  }
  return LaunchPlan(program: plan.program, arguments: arguments, data: plan.data)
}

func freePort() -> UInt16 {
  let descriptor = socket(AF_INET, SOCK_STREAM, 0)
  defer { close(descriptor) }
  var address = sockaddr_in()
  address.sin_family = sa_family_t(AF_INET)
  address.sin_addr.s_addr = INADDR_LOOPBACK.bigEndian
  var size = socklen_t(MemoryLayout<sockaddr_in>.size)
  return withUnsafeMutablePointer(to: &address) { pointer in
    pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
      bind(descriptor, $0, size)
      getsockname(descriptor, $0, &size)
    }
    return UInt16(bigEndian: pointer.pointee.sin_port)
  }
}

func bytes(_ count: Int) -> Data {
  let piece = Data((0..<4096).map { UInt8(truncatingIfNeeded: $0 &* 31) })
  var all = Data(capacity: count + piece.count)
  var number: UInt32 = 0
  while all.count < count {
    withUnsafeBytes(of: number) { all += $0 }
    all += piece
    number += 1
  }
  return all.prefix(count)
}

func request(_ method: String, _ path: String, _ body: Data = Data()) -> WireRequest {
  WireRequest(method: method, path: path, headers: [:], body: body)
}

final class Memory: SecretVault, StateStorage, CommandRunner {
  private let items = Mutex<[String: Data]>([:])
  func read(_ name: String) throws -> Data? { items.withLock { $0[name] } }
  func write(_ name: String, _ value: Data) throws { items.withLock { $0[name] = value } }
  func delete(_ name: String) throws { items.withLock { _ = $0.removeValue(forKey: name) } }
  func list() throws -> [StoredSecret] { [] }
  func load() throws -> Data? { try read("state") }
  func save(_ data: Data) throws { try write("state", data) }
  /// The program of a test build has the loopback only, which is enough here.
  func run(_ path: String, _ arguments: [String]) async -> CommandResult? {
    CommandResult(status: LinkExit.done, output: "")
  }
}

/// Plays one socket of the daemon. It gives back how much came, its digest, or as many bytes as were asked for.
final class Door: Sendable {
  private let greeting = FakeDaemon()
  private let listener: SocketListener
  private let count = Mutex(0)
  var connections: Int { count.withLock { $0 } }

  init(_ path: String) throws {
    let descriptor = socket(AF_UNIX, SOCK_STREAM, 0)
    guard withUnixAddress(path, { bind(descriptor, $0, $1) == 0 }) == true else {
      throw LinkError.noDaemon
    }
    listener = try SocketListener(descriptor)
    let listener = listener
    Task { [weak self] in
      while let caller = await listener.next() {
        self?.count.withLock { $0 += 1 }
        Task {
          try? await self?.serve(caller)
          caller.abort(.done)
        }
      }
    }
  }
  func close() { listener.close() }

  private func serve(_ caller: SocketStream) async throws {
    var got = Data()
    while got.range(of: Data("\r\n\r\n".utf8)) == nil {
      let piece = try await caller.read()
      guard !piece.isEmpty else { return }
      got += piece
    }
    let end = got.range(of: Data("\r\n\r\n".utf8))!
    let head = String(decoding: got[..<end.lowerBound], as: UTF8.self)
    var body = Data(got[end.upperBound...])
    let length =
      head.split(separator: "\r\n").first { $0.lowercased().hasPrefix("content-length:") }
      .flatMap { Int($0.split(separator: " ").last ?? "") } ?? 0
    while body.count < length { body += try await caller.read() }
    let path = head.split(separator: " ")[1]
    if path == "/never" { while try await !caller.read().isEmpty {} }
    let answer: Data
    if path == "/v1/hello" {
      answer = try await greeting.transport.send(
        WireRequest(method: "POST", path: String(path), headers: [:], body: body)
      ).body
    } else {
      answer = Int(path.dropFirst(7)).map(bytes) ?? Data(sha256Hex(body).utf8)
    }
    try await caller.write(
      Data("HTTP/1.1 200 OK\r\nContent-Length: \(answer.count)\r\n\r\n".utf8))
    try await caller.write(answer)
    try await caller.finish()
  }
}

/// Xinu Host's side as it is in the app, with the real program in its sandbox. A port of this Mac is the network, or
/// `real`: relays that run on ports of this Mac, the free one and ours.
final class Host: Sendable {
  let folder: URL
  let keeper: LinkKeeper
  let run: RunFolder
  let id: LinkKey
  let relay: LinkRelay

  init(real: [UInt16] = []) async throws {
    folder = FileManager.default.temporaryDirectory.appending(
      path: "x\(UUID().uuidString.prefix(8))")
    run = RunFolder(data: folder)
    // The daemon starts in no folder that others can open.
    try FileManager.default.createDirectory(
      at: run.folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    let port = real.first ?? freePort()
    let (memory, relay) = (
      Memory(),
      LinkRelay(kind: .free, url: real.isEmpty ? "loopback:\(port)" : StockRelay.url(port))
    )
    self.relay = relay
    let state = try StateBox(storage: memory)
    try state.change { $0.freeRelay = relay.url }
    let secrets = Secrets(vault: memory)
    id = LinkKeys.publicKey(of: try secrets.linkKey())!
    var parts = LinkKeeper.Parts(
      program: program, data: folder, isOurs: { true }, state: state, secrets: secrets,
      commands: memory, run: run, table: SystemProcesses(), clock: SystemClock())
    parts.loopback = port
    let (sockets, folder) = ([parts.gateway, parts.pairing], folder)
    parts.launcher = Launcher(
      plan: { _ in plan(sockets: sockets, data: folder, loopback: port, more: real) },
      log: { _ in })
    keeper = LinkKeeper(parts)
    await keeper.look()
  }

  func socket(_ name: String) -> String {
    run.folder.appending(path: name).path(percentEncoded: false)
  }
  var pid: Int32? { run.records().all.first { $0.role == "link" }?.pid }

  func phone(_ secret: Data) -> LinkTransport {
    LinkTransport(
      to: LinkPlace(id: id, relays: [relay]), secret: secret, carrier: LoopbackCarrier())
  }

  func end() async {
    await keeper.stop()
    try? FileManager.default.removeItem(at: folder)
  }
}
