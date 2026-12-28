import Foundation
import HelperTestSupport
import Synchronization
import Testing
import XinuProtocol

@testable import Backup
@testable import HelperCore

/// The command that starts the nights, such as `node daemon/test/support/clearing.ts`.
private let command = ProcessInfo.processInfo.environment["XINU_CLEARING"]?
  .split(separator: " ").map(String.init)

/// BR-1, joined: the real listing of this app over the real channel, and the real clearing of the daemon, which deletes
/// what no listed set needs. A disk with a bad moment costs a night and never a file.
@Suite(
  "backup-clearing", .enabled(if: command != nil, "needs the daemon; runs on GitHub's Mac"),
  .timeLimit(.minutes(20)))
struct ClearingTests {
  enum Trouble: CaseIterable {
    /// Each folder answers with "Interrupted system call".
    case interrupts
    /// The folder may not be opened.
    case refuses
    /// It is gone, and back a while later.
    case vanishes
  }

  @Test func aBadMomentOfTheDiskCostsNoFile() async throws {
    let scratch = try Scratch()
    let disk = Disk(root: try scratch.folder("disk"))
    let nights = try await Nights(disk)
    for _ in 1...3 { #expect(try await nights.pass() == .init(good: true)) }
    var hits = 0
    for trouble in Trouble.allCases {
      for place in Disk.Place.allCases {
        // A night looks at the same folder many times: the first ones, and some of the later ones.
        let looks = place == .sets ? [1, 2, 3, 4, 6, 9, 13] : [1, 3, 17, 40, 100]
        for n in looks {
          let what: Comment = "\(trouble) at look \(n) at \(place)"
          disk.fails(trouble, at: place, look: n)
          let night = try await nights.pass()
          let wasHit = try disk.mend()
          if wasHit {
            hits += 1
            #expect(!night.good, what)
            #expect(["destination_unreadable", "destination_missing"].contains(night.reason), what)
          } else {
            #expect(night == .init(good: true), what)
          }
          let bad = try await nights.look()
          #expect(bad.broken.isEmpty && bad.sets >= 3, what)
          // The next one finds all of it, and tidies up.
          #expect(try await nights.pass() == .init(good: true), what)
          let good = try await nights.look()
          #expect(good.broken.isEmpty && good.strays == 0, what)
          if !wasHit {
            print("\(trouble) at \(place): fewer than \(n) looks, \(hits) hits so far")
            break
          }
        }
      }
    }
    #expect(hits > 30, "\(hits)")
    await nights.end()
  }
}

/// A folder that does not do what it should, for one look at one of its folders.
private final class Disk: Sendable {
  enum Place: CaseIterable { case root, sets, set, blobs }
  private struct Now {
    var next: (trouble: ClearingTests.Trouble, place: Place, look: Int)?
    var wasHit = false
    var gone: URL?
  }
  let root: URL
  private let now = Mutex(Now())
  init(root: URL) { self.root = root }

  private var away: URL { root.deletingLastPathComponent().appending(path: "away") }
  private func place(of folder: URL) -> Place? {
    let names = folder.standardizedFileURL.pathComponents.dropFirst(
      root.standardizedFileURL.pathComponents.count)
    return switch (names.count, names.first) {
    case (0, _): .root
    case (1, "sets"): .sets
    case (2, "sets"): .set
    case (1, "blobs"): .blobs
    default: nil
    }
  }

  func fails(_ trouble: ClearingTests.Trouble, at place: Place, look: Int) {
    now.withLock { $0 = Now(next: (trouble, place, look)) }
  }
  /// Whether it did, and all is there again.
  func mend() throws -> Bool {
    try now.withLock { now in
      if let gone = now.gone { try FileManager.default.moveItem(at: away, to: gone) }
      defer { now = Now() }
      return now.wasHit
    }
  }

  func names(_ folder: URL) throws -> [String] {
    let trouble = now.withLock { now -> ClearingTests.Trouble? in
      guard let next = now.next, next.place == place(of: folder) else { return nil }
      now.next?.look -= 1
      guard next.look == 1 else { return nil }
      now.next = nil
      now.wasHit = true
      return next.trouble
    }
    switch trouble {
    case nil: return try Files.names(in: folder, .place)
    case .interrupts: throw FileFault(side: .place, number: EINTR)
    case .refuses:
      chmod(folder.path, 0)
      defer { chmod(folder.path, 0o700) }
      return try Files.names(in: folder, .place)
    case .vanishes:
      try FileManager.default.moveItem(at: folder, to: away)
      now.withLock { $0.gone = folder }
      return try Files.names(in: folder, .place)
    }
  }
}

/// The daemon in another process, and what it says of each night.
private final class Nights {
  struct Night: Decodable, Equatable {
    var good: Bool
    var reason: String?
  }
  struct Look: Decodable {
    let sets: Int
    let broken: [String]
    let strays: Int
  }

  private let process = Process()
  private let exit: AsyncStream<Void>
  private var lines: AsyncLineSequence<FileHandle.AsyncBytes>.AsyncIterator
  private let peer: RpcPeer
  private let serving: Task<LineChannel.End, Never>
  private let channel: LineChannel

  init(_ disk: Disk) async throws {
    let command = try #require(command)
    var ends: [Int32] = [0, 0]
    try #require(socketpair(AF_UNIX, SOCK_STREAM, 0, &ends) == 0)
    _ = fcntl(ends[0], F_SETFD, FD_CLOEXEC)
    let output = Pipe()
    exit = process.ending()
    process.executableURL = URL(filePath: "/usr/bin/env")
    process.arguments = command + [disk.root.path]
    process.standardInput = FileHandle(fileDescriptor: ends[1], closeOnDealloc: true)
    process.standardOutput = output
    lines = output.fileHandleForReading.bytes.lines.makeAsyncIterator()

    let memory = MemoryPlace()
    memory.save(try BackupPlace(disk.root))
    let later = Later()
    let state = try StateBox(storage: MemoryStorage())
    try state.change { $0.switches = ["backup"] }
    let service = HelperService(
      .init(
        state: state, secrets: Secrets(vault: MemoryVault()), mac: OpenMac(), sleep: NoSleepBlock(),
        notices: NoNotices(), prompts: Owner(), permissions: NothingNeeded(), clock: SystemClock(),
        appVersion: "1", posture: { [] }, dates: { [] }, wantsEnclave: false,
        handlers: ["backup": later]))
    let (greeting, greeted) = AsyncStream.makeStream(of: RpcPeer.self)
    let channel = LineChannel(descriptor: ends[0])
    self.channel = channel
    serving = Task { await service.serve(channel) { greeted.yield($0) } }
    try process.run()
    var peers = greeting.makeAsyncIterator()
    peer = try #require(await peers.next())
    struct First: Decodable { let data: String }
    let first: First = try await Self.next(&lines)
    later.one.withLock {
      $0 = BackupNamespace(memory: memory, data: URL(filePath: first.data)) { try disk.names($0) }
    }
  }

  func pass() async throws -> Night { try await ask(.daemonBackupLook) }
  func look() async throws -> Look { try await ask(.daemonBackupPutBack) }
  private func ask<T: Decodable>(_ method: HelperMethod) async throws -> T {
    _ = try await peer.ask(method, .object([:]))
    return try await Self.next(&lines)
  }
  private static func next<T: Decodable>(
    _ lines: inout AsyncLineSequence<FileHandle.AsyncBytes>.AsyncIterator
  ) async throws -> T {
    let line = try #require(await lines.next(), "it has ended")
    return try JSONDecoder().decode(T.self, from: Data(line.utf8))
  }

  func end() async {
    channel.close(.exit)
    _ = await serving.value
    for await _ in exit {}
  }
  deinit { if process.isRunning { process.terminate() } }

  /// The daemon says where its folder is only once the channel is open.
  private final class Later: NamespaceHandling {
    let one = Mutex<BackupNamespace?>(nil)
    func handle(_ method: HelperMethod, _ params: JSONValue) async throws -> JSONValue {
      try await #require(one.withLock { $0 }).handle(method, params)
    }
  }
}
