import Darwin
import Foundation
import HelperCore
import HelperTestSupport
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
@MainActor
@Suite(
  "link.chain", .enabled(if: command != nil, "needs the daemon; runs on GitHub's Mac"), .serialized)
struct WholeChainTests {
  @Test("a phone pairs, talks through the death of xinu-link, and hears that it was revoked")
  func chain() async throws {
    try await paired { host, client, workspace in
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
    }
  }

  @Test("the largest file goes up in parts and comes back whole, through the death of xinu-link")
  func largestFile() async throws {
    try await paired { host, _, workspace in
      let talk = try await workspace.newThread(bot: "primary", space: "work").id
      // No two parts of it are the same.
      let data = Data(
        (0..<Workspace.largestFile).lazy.map {
          UInt8(truncatingIfNeeded: ($0 &* 31) ^ ($0 >> 7) ^ ($0 >> 20))
        })
      let file = try await workspace.attach(data, name: "film.mov", mediaType: "video/quicktime")
      let parts = await workspace.store.parts(of: file.blob).map(\.sha)
      #expect(parts.count == 10)
      try await workspace.send([.attachment(file)], in: talk)
      try await eventually("one part is up", within: .seconds(180)) {
        try await !workspace.store.areUp(parts, at: Date().millis).isEmpty
      }
      if let pid = host.pid { kill(pid, SIGKILL) }
      try await eventually("the message is there", within: .seconds(180)) {
        try await workspace.store.outbox().isEmpty
      }
      try await eventually("live again") { workspace.link.isLive }
      // What this device keeps is not asked for here.
      let back = try BodyFile(workspace.store.newFile())
      defer { try? FileManager.default.removeItem(at: back.url) }
      let digest = try await workspace.engine.fetch(
        "/blobs/\(file.blob)", to: back, isUnasked: false)
      #expect(digest == file.blob)
    }
  }

  /// A phone that is paired over the link.
  private func paired(_ walk: (Host, Client, Workspace) async throws -> Void) async throws {
    let host = try await Host()
    let daemon = try LinkedDaemon(host)
    do { try await pair(host, daemon, walk) } catch {
      await daemon.stop()
      await host.end()
      throw error
    }
    await daemon.stop()
    await host.end()
  }

  private func pair(
    _ host: Host, _ daemon: LinkedDaemon,
    _ walk: (Host, Client, Workspace) async throws -> Void
  ) async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    try await eventually("the first list") { host.keeper.health == .on }
    let code = try await daemon.code(LinkPlace(id: host.id, relays: [host.relay]))
    let client = Client(
      platform: Platform(
        keys: SoftwareVault(), mirror: FolderVault(folder: folder), notifier: TestNotifier(),
        links: TestLinks(), session: TestSession()),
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
    try await walk(host, client, workspace)
    await workspace.close()
  }
}

/// The daemon as a program, whose lists go to the keeper as Xinu Host hands them over.
private final class LinkedDaemon: Sendable {
  private let process = Process()
  private let input = Pipe()
  private let exit: AsyncStream<Void>
  private let codes: AsyncStream<String>

  init(_ host: Host) throws {
    let output = Pipe()
    exit = process.ending()
    process.executableURL = URL(filePath: "/usr/bin/env")
    process.arguments =
      try #require(command) + ["--link", "--data", host.folder.path(percentEncoded: false)]
    process.standardInput = input
    process.standardOutput = output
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

  func stop() async {
    process.terminate()
    for await _ in exit {}
  }
}
