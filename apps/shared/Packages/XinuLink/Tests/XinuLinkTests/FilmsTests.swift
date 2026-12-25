import Foundation
import Testing
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuSigning
import XinuStore

@testable import LinkCore
@testable import XinuLink
@testable import XinuSync

/// The app itself on the link: its engine, its store and its uploads (FP-14).
@MainActor @Suite("link.films")
struct FilmsTests {
  private let talk = "thr_01JZ0000000000000000000001"

  /// All requests go over the link. Only the stream of events goes past it, for the daemon of the tests has none on a
  /// socket.
  private struct OverLink: Transport {
    let link: LinkTransport
    let events: any Transport
    var path: PathState { link.path }
    var pathChanges: AsyncStream<PathState> { link.pathChanges }
    func send(_ request: WireRequest) async throws -> WireAnswer { try await link.send(request) }
    func open(_ request: WireRequest) async throws -> any Socket { try await events.open(request) }
    func close() { link.close() }
  }

  private func client(_ daemon: FakeDaemon, _ way: OverLink, _ folder: URL) async throws -> Client {
    let (vault, keys) = (SoftwareVault(), KeyRef(with: daemon.publicKey))
    let signer = vault.makeDeviceKey(keys)
    let approval = try vault.makeApprovalKey(keys)
    await daemon.enrol("dev_1", signPub: signer.publicKey, approvePub: approval.publicKey)
    let identities = MemoryIdentityStore(
      Identity(
        place: .name("mac.example.net"), daemonPub: daemon.publicKey, deviceId: "dev_1", epoch: 1,
        keys: keys))
    return Client(
      platform: Platform(
        keys: vault, mirror: FolderVault(folder: folder), notifier: TestNotifier(),
        links: TestLinks(), session: TestSession()),
      identities: identities, transport: { _, _ in way })
  }

  private func until(
    _ what: Comment, within limit: Duration = .seconds(60), _ isSo: () async throws -> Bool
  ) async throws {
    let end = ContinuousClock.now + limit
    while try await !isSo() {
      guard ContinuousClock.now < end else {
        Issue.record(what)
        throw CancellationError()
      }
      try await Task.sleep(for: .milliseconds(5))
    }
  }

  /// Ten parts, no two of all films the same.
  private func film(_ number: Int) -> Data {
    var data = Data(count: 49_000_000)
    for (part, start) in stride(from: 0, to: data.count, by: Store.partSize).enumerated() {
      data[start] = UInt8(number * 10 + part + 1)
    }
    return data
  }

  /// The host serves 64 requests of a device at once, whatever they are, and the films have seventy parts.
  @Test("seven films that stand still hold up neither Stop nor Deny")
  func films() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let daemon = FakeDaemon()
    await daemon.add(
      thread: ThreadRecord(
        id: talk, bot: "sage", space: "personal", title: "Films", sessionNo: 1,
        labels: Labels(spaces: [], private: false, untrusted: false, privateSources: []),
        createdAt: 1))
    let (net, secret) = (MemoryNet(), LinkKeys.newSecret())
    let host = try await Host(on: net, daemon: daemon.transport)
    defer { host.end() }
    host.forwarder.allow(AllowList(devices: [key(secret)]))
    host.gateway.holdsParts.withLock { $0 = true }
    let client = try await client(
      daemon, OverLink(link: host.phone(secret), events: daemon.transport), folder)
    await client.start()
    guard case .open(let workspace) = client.phase else { throw CancellationError() }
    try await until("live") { workspace.link.isLive }

    var films: [MessageBlock] = []
    for number in 0..<7 {
      films.append(
        .attachment(
          try await workspace.attach(
            film(number), name: "\(number).mov", mediaType: "video/quicktime")))
    }
    try await workspace.send(films, in: talk)
    func parts() -> Int { host.gateway.seen.requests.count { $0.hasSuffix("/blobs/parts") } }
    var before = 0
    try await until("all that go at once are at the door") {
      try await Task.sleep(for: .seconds(1))
      defer { before = parts() }
      return before > 0 && parts() == before
    }
    #expect(parts() <= 8)

    try await workspace.cancel(run: "run_1", in: talk)
    try await workspace.deny("act_1", expiresAt: nil, thread: talk, card: nil)
    // The phone gives a request up after twenty seconds, and until then a film holds its place.
    try await until("both have arrived", within: .seconds(10)) {
      let paths = await daemon.seen.map(\.path)
      return paths.contains("/runs/run_1/cancel") && paths.contains("/actions/act_1/decision")
    }
    #expect(net.dials.count == 1)
    await client.take(.locked)
    host.gateway.holdsParts.withLock { $0 = false }
  }
}
