import Darwin
import Foundation
import HelperCore
import LinkReal
import Synchronization
import Testing
import XinuProtocol
import XinuSigning
import XinuSync

@testable import DaemonHost
@testable import LinkCore
@testable import XinuLink

/// The whole chain of a phone: its transport, `xinu-link` as a process in its sandbox, and the daemon's sockets.
@Suite("link.process", .serialized) struct ProcessTests {
  private let phone = LinkKeys.newSecret()
  private var key: LinkKey { LinkKeys.publicKey(of: phone)! }

  private func withHost(
    _ work: (Host, _ gateway: Door, _ pairing: Door) async throws -> Void
  ) async throws {
    let host = try await Host()
    let (gateway, pairing) = (
      try Door(host.socket("gateway.sock")), try Door(host.socket("pairing.sock"))
    )
    let result: Result<Void, any Error>
    do { result = .success(try await work(host, gateway, pairing)) } catch {
      result = .failure(error)
    }
    await host.end()
    gateway.close()
    pairing.close()
    try result.get()
  }

  private func footprint(_ pid: Int32) -> (now: UInt64, most: UInt64) {
    var usage = rusage_info_v4()
    _ = withUnsafeMutablePointer(to: &usage) { pointer in
      pointer.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) {
        proc_pid_rusage(pid, RUSAGE_INFO_V4, $0)
      }
    }
    return (usage.ri_phys_footprint, usage.ri_lifetime_max_phys_footprint)
  }

  @Test("link.files: 25 and 50 MB each way arrive whole, and the program holds little of them")
  func files() async throws {
    try await withHost { host, _, _ in
      await host.keeper.admit(LinkAdmitParams(devices: [key]))
      try await eventually("it is on") { host.keeper.health == .on }
      let pid = try #require(host.pid)
      let idle = footprint(pid).now
      let way = host.phone(phone)
      for megabytes in [25, 50] {
        let file = bytes(megabytes << 20)
        let sum = try await way.send(request("POST", "/sum", file))
        #expect(String(decoding: sum.body, as: UTF8.self) == sha256Hex(file))
        #expect(try await way.send(request("GET", "/bytes/\(file.count)")).body == file)
      }
      let most = footprint(pid).most
      print("xinu-link: \(idle >> 10) KB idle, \(most >> 10) KB at most")
      #expect(idle < 15 << 20 && most < 50 << 20)
      #expect(host.pid == pid)
    }
  }

  @Test("link.killed: it is back by itself, and the same transport goes on")
  func killed() async throws {
    try await withHost { host, gateway, _ in
      await host.keeper.admit(LinkAdmitParams(devices: [key]))
      let way = host.phone(phone)
      try await eventually("the phone gets through") {
        (try? await way.send(request("GET", "/bytes/1")))?.status == 200
      }
      let pid = try #require(host.pid)
      let start = ContinuousClock.now
      kill(pid, SIGKILL)
      try await eventually("the phone gets through again") {
        (try? await way.send(request("GET", "/bytes/2")))?.status == 200
      }
      // The two seconds of the gate are measured on a Mac at rest. Here many builds may run.
      print("xinu-link was back after \(start.duration(to: .now))")
      #expect(host.pid != pid && gateway.connections >= 2)
    }
  }

  @Test("link.revoked, link.code_key: who leaves the list is out, and a code reaches one door")
  func admission() async throws {
    try await withHost { host, gateway, pairing in
      let code = LinkKeys.secret(ofCode: Data(repeating: 7, count: 16))
      let codeKey = LinkKeys.publicKey(of: code)!
      await host.keeper.admit(LinkAdmitParams(devices: [key], code: codeKey))
      try await eventually("it is on") { host.keeper.health == .on }
      let (way, guest) = (host.phone(phone), host.phone(code))
      #expect(try await guest.send(request("GET", "/bytes/1")).status == 200)
      #expect(gateway.connections == 0 && pairing.connections == 1)
      let waiting = Task { try await way.send(request("GET", "/never")) }
      try await eventually("the request runs") { gateway.connections == 1 }
      let start = ContinuousClock.now
      await host.keeper.admit(
        LinkAdmitParams(devices: [], gone: [LinkGone(key: key, word: "a word")]))
      await #expect(throws: TransportError.notListed(word: "a word")) { try await waiting.value }
      print("the revoked phone was out after \(start.duration(to: .now))")
      await #expect(throws: TransportError.notListed(word: nil)) {
        try await guest.send(request("GET", "/bytes/1"))
      }
      #expect(gateway.connections == 1 && pairing.connections == 1)
    }
  }

  @Test("SEC-129: nobody gets through to an isolated Mac")
  func isolated() async throws {
    try await withHost { host, gateway, _ in
      await host.keeper.admit(LinkAdmitParams(devices: [key]))
      let way = host.phone(phone)
      try await eventually("the phone gets through") {
        (try? await way.send(request("GET", "/bytes/1")))?.status == 200
      }
      let before = gateway.connections
      try await host.keeper.isolate()
      #expect(host.pid == nil)
      await #expect(throws: TransportError.self) { try await way.send(request("GET", "/bytes/1")) }
      #expect(gateway.connections == before)
      try await host.keeper.rejoin()
      try await eventually("the phone gets through again") {
        (try? await way.send(request("GET", "/bytes/1")))?.status == 200
      }
    }
  }

  @Test("link.logs: what the library writes with an address and a key reaches nobody")
  func logs() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(
      path: "xl-\(UUID().uuidString.suffix(12))")
    defer { try? FileManager.default.removeItem(at: folder) }
    let port = freePort()
    let box = Box()
    let launcher = Launcher(
      plan: { _ in plan(sockets: [], data: folder, loopback: port) },
      log: { box.add($0) })
    let process = try launcher.launch()
    let secret = LinkKeys.newSecret()
    let order = LinkOrder(
      start: .init(key: base64url(secret), gateway: "/g", pairing: "/p"),
      allow: LinkAdmitParams(devices: [key]),
      relays: [LinkRelay(kind: .free, url: "loopback:\(port)")])
    process.channel.send(try JSONEncoder().encode(order))
    var said = ""
    for await line in process.channel.lines {
      said += String(decoding: line, as: UTF8.self)
      let report = try JSONDecoder().decode(LinkReport.self, from: line)
      if let words = report.counts?.words, words >= 2 { break }
      // The next order makes it count again.
      process.channel.send(try JSONEncoder().encode(LinkOrder(allow: order.allow)))
      try await Task.sleep(for: .milliseconds(20))
    }
    // The key is in no argument, which every program of this Mac can read.
    let arguments = await SystemCommands().run(
      "/bin/ps", ["-ww", "-o", "command=", "-p", String(process.pid)])
    #expect(arguments?.output.contains("xinu-link") == true)
    process.channel.close(.exit)
    #expect(await process.ended().code == LinkExit.done)
    let all = [said, arguments?.output ?? "", box.text]
    #expect(box.text.isEmpty)
    for text in all {
      #expect(!text.contains(base64url(secret)) && !text.contains(key))
    }
    #expect(!said.contains("loopback") && !said.contains(String(port)))
  }

  @Test("a line that is no order ends it, and so does another argument")
  func wrongOrders() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(
      path: "xl-\(UUID().uuidString.suffix(12))")
    defer { try? FileManager.default.removeItem(at: folder) }
    let process = try Launcher(plan: { _ in plan(sockets: [], data: folder) }, log: { _ in })
      .launch()
    process.channel.send(Data("{}".utf8))
    #expect(await process.ended().code == LinkExit.badOrder)
    #expect(await SystemCommands().run(program, ["--other"])?.status == LinkExit.badOrder)
    #expect(
      await SystemCommands().run(program, [LinkExit.check])?.status
        == (RealCarrier.isBuilt ? LinkExit.done : LinkExit.notBuilt))
    // Outside its sandbox it ends before it has read who it is.
    let bare = await SystemCommands().run(program, [])
    #expect(RealCarrier.isBuilt == (bare?.status == LinkExit.blocked))
  }
}

private final class Box: Sendable {
  private let data = Mutex(Data())
  func add(_ more: Data) { data.withLock { $0 += more } }
  var text: String { String(decoding: data.withLock { $0 }, as: UTF8.self) }
}
