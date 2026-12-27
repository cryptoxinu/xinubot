import CoreImage
import Foundation
import Testing
import XinuProtocol
import XinuSigning
import XinuStore

@testable import XinuSync

@MainActor @Suite struct BotPictureCacheTests {
  private let daemon = FakeDaemon()
  private let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
  private let damaged = Data("damaged copy".utf8)

  private func damage(_ digest: Sha256, in store: Store) throws {
    let file = try store.newFile()
    defer { try? FileManager.default.removeItem(at: file.url) }
    try file.write(damaged)
    try file.finish()
    try store.keepSeenFile(movedFrom: file.url, as: digest, since: store.purges)
    try #require(store.file(digest) == damaged)
  }

  @Test func aDamagedPictureIsFetchedOnceAndWorksOfflineAfterRestart() async throws {
    defer { try? FileManager.default.removeItem(at: folder) }
    let image = CIImage(color: CIColor(red: 1, green: 0, blue: 0))
      .cropped(to: CGRect(x: 0, y: 0, width: 64, height: 64))
    let jpeg = try #require(
      CIContext(options: [.useSoftwareRenderer: true]).jpegRepresentation(
        of: image, colorSpace: CGColorSpaceCreateDeviceRGB(), options: [:]))
    let digest = sha256Hex(jpeg)
    await daemon.keep(jpeg)
    let device = try await Device(daemon, id: "dev_1", mirror: FolderVault(folder: folder))
    let workspace = try await device.open()
    try damage(digest, in: workspace.store)

    #expect(try await workspace.botPicture(digest) == jpeg)
    #expect(workspace.store.file(digest) == jpeg)
    #expect(try await workspace.botPicture(digest) == jpeg)
    #expect(await daemon.seen.count { $0.method == "GET" && $0.path == "/blobs/\(digest)" } == 1)
    await workspace.close()

    await daemon.turn { $0.unreachable = .noInternet }
    let again = device.relaunched()
    await again.client.start()
    let later = try opened(again.client)
    #expect(try await later.botPicture(digest) == jpeg)
    await later.close()
  }

  @Test func aWrongAnswerCannotReplaceTheCachedPictureOrServeOffline() async throws {
    defer { try? FileManager.default.removeItem(at: folder) }
    let digest = sha256Hex("wanted picture")
    await daemon.keep(Data("different picture".utf8), as: digest)
    let device = try await Device(daemon, id: "dev_1", mirror: FolderVault(folder: folder))
    let workspace = try await device.open()
    try damage(digest, in: workspace.store)

    await #expect(throws: WorkspaceError.wrongBytes) { try await workspace.botPicture(digest) }
    #expect(workspace.store.file(digest) == damaged)
    await workspace.pauseSync()
    await #expect(throws: TransportError.hostSilent) { try await workspace.botPicture(digest) }
    #expect(await daemon.seen.count { $0.method == "GET" && $0.path == "/blobs/\(digest)" } == 1)
    await workspace.close()
  }

  @Test func replacingAPictureStillObservesTheLimitForAutomaticDownloads() async throws {
    defer { try? FileManager.default.removeItem(at: folder) }
    let large = Data(count: SyncEngine.largestUnaskedCostly + 1)
    let digest = sha256Hex(large)
    await daemon.keep(large)
    let device = try await Device(daemon, id: "dev_1", mirror: FolderVault(folder: folder))
    let workspace = try await device.open()
    try damage(digest, in: workspace.store)
    daemon.way.isCostly = true

    await #expect(throws: AnswerTooLarge(size: large.count)) {
      try await workspace.botPicture(digest)
    }
    #expect(workspace.store.file(digest) == damaged)
    await workspace.close()
  }
}
