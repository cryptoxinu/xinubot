import Foundation
import ImageIO
import Look
import Testing
import XinuProtocol
import XinuSecurity
import XinuSigning
import XinuStore

@testable import XinuDemo
@testable import XinuFeatures

@MainActor @Suite struct NoticeFacesTests {
  @Test func aThumbnailUsesOnlyAVerifiedLocalJPEG() async throws {
    let (demo, workspace) = try await open()
    let data = DemoPictures.photo(1, width: 200, height: 100)
    let digest = sha256Hex(data)
    let missing = String(repeating: "b", count: 64)
    let before = await demo.daemon.seen.filter { $0.path.hasPrefix("/blobs/") }.count
    #expect(await NoticeFaces.cached(missing, in: workspace) == nil)
    try workspace.store.keepOwnFile(data, as: missing)
    #expect(await NoticeFaces.cached(missing, in: workspace) == nil)
    try workspace.store.keepOwnFile(data, as: digest)
    let image = try #require(await NoticeFaces.cached(digest, in: workspace))
    let face = BotFace(slug: "mara", name: "Mara", shape: "egg", picture: digest)
    let needs = try #require(NoticeFaces.png(face, image, .needs))
    let done = try #require(NoticeFaces.png(face, image, .done))
    #expect(needs != done)
    for bytes in [needs, done] {
      let source = try #require(CGImageSourceCreateWithData(bytes as CFData, nil))
      let thumbnail = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
      #expect(thumbnail.width == 76 && thumbnail.height == 76)
      #expect(bytes.range(of: Data(DemoPictures.takenAt.utf8)) == nil)
    }
    #expect(await demo.daemon.seen.filter { $0.path.hasPrefix("/blobs/") }.count == before)
  }

  @Test func theRosterAloneChoosesWhichPicturesCanBeKept() async throws {
    let (demo, workspace) = try await open()
    let roster = RosterModel(workspace: workspace)
    let cache = NoticeFaces()
    let bytes = DemoPictures.photo(2, width: 64, height: 64)
    // The Mac names the small copy in its notices, so the large one alone is not enough.
    let digest = sha256Hex(bytes)
    let large = sha256Hex("the large one")
    try workspace.store.keepOwnFile(bytes, as: digest)
    var content = RosterContent()
    content.bots = [
      BotRecord(
        slug: "mara", name: "Mara", state: .active, primary: true, spaces: ["personal"],
        look: BotLook(shape: "egg", colour: "tomato", picture: large, small: digest))
    ]
    content.roster.pinned = ["mara", "mara"]
    roster.take(content)
    #expect(roster.pinned.map(\.id) == ["mara"])
    await workspace.allowNotices()
    #expect(NoticeFaces.selection(roster) == [])
    try workspace.show(previews: true)
    #expect(NoticeFaces.selection(roster)?.map(\.slug) == ["mara"])
    #expect(NoticeFaces.selection(roster)?.first?.smallest == digest)
    let keys = try #require(try demo.identities.identity()?.keys)
    var body = PushBody(kind: "question", title: "Mara", body: "Ready?", url: "xinubot://thread/t")
    body.bot = "mara"
    body.picture = digest
    await cache.update(roster)
    #expect(demo.identities.preview(body, for: keys).picture != nil)
    content.bots[0].look?.gone = true
    roster.take(content)
    await cache.update(roster)
    // Even a late completion from the avatar that was on screen cannot put it back.
    let image = try #require(await NoticeFaces.cached(digest, in: workspace))
    cache.loaded(image, digest: digest, in: roster)
    #expect(demo.identities.preview(body, for: keys).picture == nil)
    #expect(NoticeFaces.selection(roster) == [])
    content.bots[0].look?.gone = false
    content.bots[0].state = .archived
    roster.take(content)
    #expect(NoticeFaces.selection(roster) == [])
  }
}
