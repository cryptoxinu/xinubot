import Darwin
import Foundation
import HelperCore
import Testing
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuStore

@testable import DaemonHost
@testable import XinuLink
@testable import XinuSync

/// The command that starts the daemon beside a Mac that says yes: `node daemon/test/support/mac-server.ts`.
private let command = ProcessInfo.processInfo.environment["XINU_SERVER"]?
  .split(separator: " ").map(String.init)

/// The app, `xinu-link` in its sandbox and the real daemon, which has no port.
@MainActor @Suite("link.chain", .enabled(if: command != nil), .serialized)
struct WholeChainTests {
  @Test("a phone pairs, talks through the death of xinu-link, and hears that it was revoked")
  func chain() async throws {
    let host = try await Host()
    let daemon = try LinkedDaemon(host)
    do { try await walk(host, daemon) } catch {
      daemon.stop()
      await host.end()
      throw error
    }
    daemon.stop()
    await host.end()
  }

  private func walk(_ host: Host, _ daemon: LinkedDaemon) async throws {
    try await eventually("the first list") { host.keeper.health == .on }
    let code = try await daemon.code(LinkPlace(id: host.id, relays: [host.relay]))
    let client = Client(
      platform: Platform(
        keys: SoftwareVault(), mirror: MemoryVault(), notifier: TestNotifier(), links: TestLinks(),
        session: TestSession()),
      identities: MemoryIdentityStore(), transport: AppWays.standard)
    await client.start()
    client.beginPairing(.first)
    let pairing = try #require(client.pairing)
    await pairing.scanned(code, deviceName: "Test phone")
    await pairing.answer(match: true)
    #expect(pairing.step == .done)
    guard case .open(let workspace) = client.phase else {
      Issue.record("not open")
      return
    }
    try await eventually("live") { workspace.link.isLive }

    let talk = try await workspace.newThread(bot: "primary", space: "work").id
    let said = (0..<12).map { "message \($0)" }
    for (n, text) in said.enumerated() {
      if n % 5 == 2, let pid = host.pid { kill(pid, SIGKILL) }
      try await workspace.send([.text(TextBlock(text: text, inputKind: .typed))], in: talk)
    }
    try await eventually("all of it is there, once and in order") {
      let waiting = try await workspace.store.outbox()
      let there = try await workspace.store.thread(talk, limit: 1000).messages
        .filter { $0.role == .owner }.flatMap(\.blocks)
        .compactMap { if case .text(let block) = $0 { block.text } else { nil } }
      return there == said && waiting.isEmpty
    }
    try await eventually("live again") { workspace.link.isLive }

    let own = Mutation(kind: .other, route: "POST /devices/\(workspace.deviceId)/revoke")
    _ = try? await workspace.now(own)
    try await eventually("it hears the signed word and keeps nothing") {
      if case .unpaired = client.phase { true } else { false }
    }
    await workspace.close()
  }
}

/// The daemon as a program, whose lists go to the keeper as Xinu Host hands them over.
private final class LinkedDaemon: Sendable {
  private let process = Process()
  private let input = Pipe()
  private let codes: AsyncStream<String>

  init(_ host: Host) throws {
    let output = Pipe()
    process.executableURL = URL(filePath: "/usr/bin/env")
    process.arguments =
      try #require(command) + ["--link", "--data", host.folder.path(percentEncoded: false)]
    process.standardInput = input
    process.standardOutput = output
    process.standardError = FileHandle.nullDevice
    let (codes, found) = AsyncStream.makeStream(of: String.self)
    self.codes = codes
    let lines = output.fileHandleForReading.bytes.lines
    Task {
      do {
        for try await line in lines {
          guard line.hasPrefix("admit ") else {
            found.yield(line)
            continue
          }
          let list = Data(line.dropFirst("admit ".count).utf8)
          await host.keeper.admit(try JSONDecoder().decode(LinkAdmitParams.self, from: list))
        }
      } catch { Issue.record(error) }
      found.finish()
    }
    try process.run()
  }

  func code(_ place: LinkPlace) async throws -> String {
    try input.fileHandleForWriting.write(
      contentsOf: Data("pair ".utf8) + JSONEncoder().encode(place) + Data("\n".utf8))
    for await code in codes { return code }
    throw CancellationError()
  }

  func stop() {
    process.terminate()
    process.waitUntilExit()
  }
}
