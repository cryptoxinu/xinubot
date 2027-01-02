import AVFoundation
import Foundation
import ImageIO
import SwiftUI
import Testing
import UniformTypeIdentifiers
import XinuCards
import XinuCompat
import XinuProtocol
import XinuStore
import XinuSync

@testable import XinuDemo
@testable import XinuFeatures

private func about(_ data: Data) throws -> [CFString: Any] {
  let source = try #require(CGImageSourceCreateWithData(data as CFData, nil))
  return try #require(
    CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any])
}

private func photo(_ number: Int, isLive: Bool = false, of type: UTType = .jpeg) -> PickedItem {
  PickedItem(
    PickedFile(
      data: DemoPictures.photo(number, width: 300, height: 200, type: type),
      name: "IMG_\(number).\(type.preferredFilenameExtension ?? "jpg")", type: type, isLive: isLive,
      isPhoto: true))
}

/// What a picture is made into on the device before anything of it can leave (rule 3).
@Suite struct AttachPrepare {
  private func ready(
    _ data: Data, _ type: UTType, name: String = "IMG_1.HEIC"
  ) async -> Preparation.Ready {
    await Preparation.of(PickedFile(data: data, name: name, type: type), lend: Self.lend)
  }

  @Sendable private static func lend(_ data: Data, _ name: String) throws -> URL {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    try data.write(to: folder.appending(path: name))
    return folder.appending(path: name)
  }

  private func prepared(
    _ data: Data, _ type: UTType, name: String = "IMG_1.HEIC"
  ) async throws -> PickedFile {
    try #require(await ready(data, type, name: name).copy)
  }

  @Test(arguments: [UTType.jpeg, .heic, .png, .tiff])
  func theCopyIsASmallJPEGWithoutThePlace(_ type: UTType) async throws {
    let original = DemoPictures.photo(1, width: 4000, height: 3000, type: type)
    #expect(try about(original)[kCGImagePropertyGPSDictionary] != nil)
    let copy = try await prepared(original, type)
    let after = try about(copy.data)
    #expect(PictureFacts(copy.data)?.type == .jpeg && copy.name == "IMG_1.jpg")
    #expect(after[kCGImagePropertyPixelWidth] as? Int == 2048)
    #expect(after[kCGImagePropertyPixelHeight] as? Int == 1536)
    #expect(after[kCGImagePropertyGPSDictionary] == nil)
    // Neither the camera nor anything else of it: the bytes do not name it anywhere.
    #expect(copy.data.range(of: Data("Invented Camera".utf8)) == nil)
    let notes = after[kCGImagePropertyExifDictionary] as? [CFString: Any]
    #expect(notes?[kCGImagePropertyExifDateTimeOriginal] as? String == DemoPictures.takenAt)
  }

  @Test func aPhotoTakenOnItsSideStandsUpright() async throws {
    let copy = try await prepared(
      DemoPictures.photo(1, width: 1200, height: 800, notes: .init(orientation: 6)), .jpeg)
    let facts = try #require(PictureFacts(copy.data))
    #expect((facts.width, facts.height) == (800, 1200))
    #expect(try about(copy.data)[kCGImagePropertyOrientation] as? Int ?? 1 == 1)
  }

  /// It is never made larger, and what was clear is white and not black.
  @Test func aSmallDrawingKeepsItsSizeAndGetsAWhiteGround() async throws {
    let copy = try await prepared(DemoPictures.clearPNG(width: 400, height: 300), .png)
    let source = try #require(CGImageSourceCreateWithData(copy.data as CFData, nil))
    let image = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
    #expect((image.width, image.height) == (400, 300))
    var pixel = [UInt8](repeating: 0, count: 4)
    let context = try #require(
      CGContext(
        data: &pixel, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
        space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
    // The upper left corner, where the drawing has nothing.
    context.draw(image, in: CGRect(x: 0, y: -299, width: 400, height: 300))
    #expect(pixel[0] > 245 && pixel[1] > 245 && pixel[2] > 245)
  }

  @Test func whatIsNoPictureIsNotTouched() async {
    let svg = Data("<svg xmlns=\"http://www.w3.org/2000/svg\"/>".utf8)
    for (data, type) in [(svg, UTType.svg), (Data("hello".utf8), .png), (Data(), .jpeg)] {
      let made = await ready(data, type, name: "x")
      #expect(made.copy == nil && !made.isPicture && !made.hasPlace)
    }
  }

  /// What a file is, its bytes say. A photo with another ending would go with its place, and nobody would know.
  @Test(arguments: ["IMG_1", "IMG_1.jpg_large", "IMG_1.bin", "IMG_1.pdf"])
  func aPhotoWithAnotherEndingLosesItsPlace(_ name: String) async throws {
    let type = UTType(filenameExtension: (name as NSString).pathExtension) ?? .data
    let made = await ready(DemoPictures.photo(1), type, name: name)
    #expect(made.type == .jpeg && made.hasPlace)
    let copy = try #require(made.copy)
    #expect(copy.name == "IMG_1.jpg")
    #expect(try about(copy.data)[kCGImagePropertyGPSDictionary] == nil)
    let elsewhere = await ready(
      DemoPictures.photo(1, notes: .init(hasPlace: false)), type, name: name)
    #expect(!elsewhere.hasPlace)
  }

  /// A fax or a paper from an office scanner goes with all of its pages.
  @Test func aTIFFOfThreePagesBecomesAPaperOfThree() async throws {
    let made = await ready(DemoPictures.pages(3, type: .tiff), .tiff, name: "Fax.tiff")
    let copy = try #require(made.copy)
    #expect(copy.name == "Fax.pdf" && copy.type == .pdf && !made.hasPlace)
    let paper = try #require(
      CGDataProvider(data: copy.data as CFData).flatMap { CGPDFDocument($0) })
    #expect(paper.numberOfPages == 3)
    for page in 1...3 {
      // 400 by 300 dots, which is 200 by 150 points at 144 dots to the inch.
      #expect(paper.page(at: page)?.getBoxRect(.mediaBox).size == CGSize(width: 200, height: 150))
    }
  }

  /// It goes as it moves, without the remarks that are in it.
  @Test func aMovingPictureKeepsAllItsFrames() async throws {
    let plain = DemoPictures.pages(3, type: .gif)
    let bare = await ready(plain, .gif, name: "wave.gif")
    #expect(bare.isPicture && (bare.copy == nil || (bare.copy?.data.count ?? 0) < plain.count))
    var noted = plain
    noted.insert(contentsOf: [0x21, 0xfe, 6] + Array("secret".utf8) + [0], at: headOf(gif: plain))
    let copy = try #require(await ready(noted, .gif, name: "wave.gif").copy)
    #expect(copy.name == "wave.gif" && copy.type == .gif)
    #expect(copy.data.range(of: Data("secret".utf8)) == nil)
    let source = try #require(CGImageSourceCreateWithData(copy.data as CFData, nil))
    #expect(CGImageSourceGetCount(source) == 3)
    for frame in 0..<3 { #expect(CGImageSourceCreateImageAtIndex(source, frame, nil) != nil) }
    // It still runs for ever.
    #expect(copy.data.range(of: Data("NETSCAPE2.0".utf8)) != nil)
    #expect(Preparation.withoutNotes(gif: noted.prefix(noted.count / 2)) == nil)
  }

  private func headOf(gif: Data) -> Int {
    let flags = gif[10]
    return 13 + (flags & 0x80 == 0 ? 0 : 3 << (Int(flags & 7) + 1))
  }

  /// A chat in one long screenshot keeps the width of the phone, so its words can still be read.
  @Test func aLongScreenshotKeepsAWidthThatCanBeRead() async throws {
    let long = DemoPictures.photo(1, width: 1290, height: 12_000, type: .png)
    let after = try about(try await prepared(long, .png, name: "Chat.png").data)
    #expect(after[kCGImagePropertyPixelWidth] as? Int == 1290)
    #expect(after[kCGImagePropertyPixelHeight] as? Int == 12_000)
    #expect(Preparation.side(4000, 3000) == 2048 && Preparation.side(300, 200) == 300)
    // Across too. It is bounded by its dots in all, and by what a JPEG can hold.
    #expect(Preparation.side(20_000, 1000) == 17_888)
    #expect((64_999...65_000).contains(Preparation.side(100, 90_000)))
    for (width, height) in [(1290, 40_000), (3000, 30_000), (9000, 1290)] {
      let side = Double(Preparation.side(width, height))
      let share = side / Double(max(width, height))
      #expect(Double(width) * share * Double(height) * share <= 16_010_000)
    }
  }

  /// The notes of a camera: its name, and that it was held upright.
  private static let camera: [UInt8] =
    [0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 2, 1, 0x10, 0, 2, 0, 0, 0, 16, 0, 0, 0, 38]
    + [1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0] + Array("Invented Camera\0".utf8)

  private func frames(_ data: Data) throws -> [CGImage] {
    let source = try #require(CGImageSourceCreateWithData(data as CFData, nil))
    return (0..<CGImageSourceGetCount(source)).compactMap {
      CGImageSourceCreateImageAtIndex(source, $0, nil)
    }
  }

  /// Its frames stay as they are, and nothing names the camera any more (FP-17).
  @Test func aMovingPNGLosesWhatTheCameraNoted() async throws {
    let plain = DemoPictures.pages(3, type: .png)
    var noted = plain
    // Behind the first chunk, which has thirteen bytes.
    noted.insert(
      contentsOf: Preparation.chunk("eXIf", Self.camera)
        + Preparation.chunk("tEXt", Array("Comment\0secret".utf8)), at: 33)
    let camera = try about(noted)[kCGImagePropertyTIFFDictionary] as? [CFString: Any]
    #expect(camera?[kCGImagePropertyTIFFModel] as? String == "Invented Camera")
    let made = await ready(noted, .png, name: "wave.png")
    #expect(made.hasNotes && made.isPicture)
    let copy = try #require(made.copy)
    #expect(copy.name == "wave.png" && copy.type == .png)
    for word in ["Invented", "secret"] { #expect(copy.data.range(of: Data(word.utf8)) == nil) }
    #expect(try frames(copy.data).count == 3)
    #expect(
      try frames(copy.data).map(\.dataProvider?.data) == frames(plain).map(\.dataProvider?.data))
    // How it was held stays, or it would lie on its side.
    #expect(try about(copy.data)[kCGImagePropertyOrientation] as? Int == 6)
    #expect(await !ready(copy.data, .png, name: "wave.png").hasNotes)
    // A broken one cannot be cleaned, and says what goes along.
    #expect(Preparation.withoutNotes(png: noted.dropLast(20), orientation: 1) == nil)
  }

  @Test func aMovingWebPLosesWhatTheCameraNoted() async throws {
    func number(_ value: Int, _ bytes: Int) -> [UInt8] {
      (0..<bytes).map { UInt8(truncatingIfNeeded: value >> (8 * $0)) }
    }
    func piece(_ name: String, _ data: [UInt8]) -> [UInt8] {
      Array(name.utf8) + number(data.count, 4) + data + (data.count % 2 == 1 ? [0] : [])
    }
    func file(_ flags: UInt8, _ notes: [UInt8]) -> Data {
      // One dot, drawn twice.
      let dot = piece(
        "VP8L", [0x2f, 0, 0, 0, 0x10, 7, 0x10, 0x11, 0x11, 0x88, 0x88, 0xfe, 7])
      let frame = piece("ANMF", number(0, 12) + number(100, 3) + [0] + dot)
      let body =
        Array("WEBP".utf8) + piece("VP8X", [flags, 0, 0, 0] + number(0, 6))
        + piece("ANIM", number(0, 6)) + frame + frame + notes
      return Data(Array("RIFF".utf8) + number(body.count, 4) + body)
    }
    let noted = file(0x0e, piece("EXIF", Self.camera) + piece("XMP ", Array("secret".utf8)))
    #expect(try frames(noted).count == 2)
    #expect(Preparation.withoutNotes(webP: noted, orientation: 1) == file(2, []))
    #expect(try frames(file(2, [])).count == 2)
    let held = try #require(Preparation.withoutNotes(webP: noted, orientation: 6))
    #expect(held.range(of: Data("Invented".utf8)) == nil && held[20] == 0x0a)
    #expect(try frames(held).count == 2)
    #expect(Preparation.withoutNotes(webP: noted.dropLast(4), orientation: 1) == nil)
  }

  /// A film goes as it is, but for its place, wherever that is written (FP-16).
  @Test(arguments: [DemoPictures.FilmPlace.film, .track])
  func aFilmLosesItsPlace(_ place: DemoPictures.FilmPlace) async throws {
    let film = try await DemoPictures.film(place: place)
    #expect(film.range(of: Data("+12.5000+045.5000/".utf8)) != nil)
    let made = await ready(film, .quickTimeMovie, name: "IMG_7.MOV")
    let copy = try #require(made.copy)
    #expect(made.hasPlace && !made.isPicture && copy.name == "IMG_7.MOV")
    #expect(copy.data.range(of: Data("+12.5000+045.5000/".utf8)) == nil)
    #expect(copy.data.count > film.count / 2)
    try await checkFilmFrames(copy.data)
    let plain = await ready(
      try await DemoPictures.film(), .quickTimeMovie, name: "IMG_8.MOV")
    #expect(plain.copy == nil && !plain.hasPlace)
  }

  /// Read the JPEGs straight from the video track, without needing a video decoder.
  private func checkFilmFrames(_ data: Data) async throws {
    let url = try Self.lend(data, "copy.mov")
    defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
    let asset = AVURLAsset(url: url)
    let tracks = try await asset.loadTracks(withMediaType: .video)
    let track = try #require(tracks.first)
    let reader = try AVAssetReader(asset: asset)
    let samples = reader.outputProvider(
      for: AVAssetReaderTrackOutput(track: track, outputSettings: nil))
    try reader.start()
    var count = 0
    while let buffer = try await samples.next() {
      // With nil output settings the reader can also send timing markers without frames.
      if buffer.contentType == .markerOnly { continue }
      for sample in buffer.splitSamples() {
        guard case .dataBuffer(let bytes) = sample.content else {
          Issue.record("Expected a JPEG frame, got \(sample.contentType)")
          return
        }
        #expect(sample.sampleCount == 1)
        let jpeg = Data(bytes)
        #expect(PictureFacts(jpeg)?.type == .jpeg)
        #expect(try frames(jpeg).count == 1)
        count += 1
      }
    }
    #expect(count == 10)
  }

  /// One that nobody could look at is taken to tell its place, and says that it was not checked (BR8-32).
  @Test func aFilmThatCannotBeLookedAtSaysSo() async throws {
    struct Trouble: Error {}
    let film = try await DemoPictures.film()
    let file = PickedFile(data: film, name: "IMG_8.MOV", type: .quickTimeMovie)
    let full = await Preparation.of(file) { _, _ in throw Trouble() }
    #expect(full.hasPlace && full.isUnsure && full.copy == nil)

    // Neither the film nor its copy can be read, so no copy is offered as one without the place.
    let unread = try #require(
      await Film.ready(file, lend: Self.lend, looks: { _ in throw Trouble() }))
    #expect(unread.hasPlace && unread.isUnsure && unread.copy == nil)
    // Only the film cannot be read. The copy without its place can be, and goes instead.
    let copied = try #require(
      await Film.ready(file, lend: Self.lend) { film in
        if film.url.lastPathComponent.hasPrefix("plain") { return false }
        throw Trouble()
      })
    #expect(copied.hasPlace && copied.isUnsure && copied.copy != nil)
  }
}

@MainActor @Suite struct AttachTwelve {
  private func model(_ workspace: Workspace) async throws -> ThreadModel {
    for await content in workspace.store.observeRoster() {
      if let talk = content.threads.first(where: { $0.thread.bot == "poppy" }) {
        return ThreadModel(talk.id, workspace: workspace)
      }
    }
    throw CancellationError()
  }

  private func running(_ model: ThreadModel) async throws -> Task<Void, Never> {
    let task = Task { await model.follow() }
    try await eventually("loaded") { model.isLoaded }
    return task
  }

  @Test func aPhotoForASideQuestionCannotBeSentToTheJobInstead() async throws {
    let (demo, workspace) = try await open(.scene("shelf"))
    let model = ThreadModel(DemoScenes.boats, workspace: workspace)
    let follow = try await running(model)
    defer { follow.cancel() }
    let suite = UUID().uuidString
    model.photoDefaults = try #require(UserDefaults(suiteName: suite))
    defer { model.photoDefaults.removePersistentDomain(forName: suite) }
    try await eventually("the job is there") { model.canStop }
    model.composer.isBeside = true
    await model.take([photo(1)])
    let draft = model.composer.typed
    #expect(await !model.sendMessage())
    let warning = try #require(model.photoWarning)
    model.composer.isBeside = false
    #expect(await !model.sendMessage(confirming: warning))
    #expect(model.composer.typed == draft)
    #expect(try await workspace.store.outbox().isEmpty)
    #expect(await demo.daemon.taken.isEmpty)
  }

  @Test func aDifferentTaskCannotTravelWithTheConfirmedPhoto() async throws {
    let (demo, workspace) = try await open()
    let model = try await model(workspace)
    let follow = try await running(model)
    defer { follow.cancel() }
    let suite = UUID().uuidString
    model.photoDefaults = try #require(UserDefaults(suiteName: suite))
    defer { model.photoDefaults.removePersistentDomain(forName: suite) }
    model.take(Wish(bot: "poppy", about: "Trip search"))
    model.text = "Check this picture."
    await model.take([photo(1)])
    let draft = model.composer.typed
    #expect(await model.askInNewThread() == nil)
    let warning = try #require(model.photoWarning)
    await demo.daemon.turn { $0.holds = "/threads" }
    let tap = Task { await model.askInNewThread(confirming: warning) }
    do {
      try await eventually("the new talk was requested") {
        await demo.daemon.seen.contains { $0.method == "POST" && $0.path == "/threads" }
      }
    } catch {
      await demo.daemon.letGo()
      throw error
    }
    model.take(Wish(bot: "poppy", about: "Packing list"))
    await demo.daemon.letGo()
    let other = try #require(await tap.value)
    #expect(model.about == "Packing list")
    #expect(model.composer.typed == draft)
    #expect(try await workspace.store.outbox().isEmpty)
    #expect(await !demo.daemon.messages.contains { $0.threadId == other })
  }

  @Test(arguments: [false, true])
  func theFirstPhotoWaitsBeforeEitherSend(_ newThread: Bool) async throws {
    let (demo, workspace) = try await open()
    let model = try await model(workspace)
    let follow = try await running(model)
    defer { follow.cancel() }
    let suite = UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    model.photoDefaults = defaults
    let before = await demo.daemon.threads.count
    let note = PickedItem(PickedFile(data: Data("note".utf8), name: "note.txt", type: .plainText))
    // From Files or paste, with no picture name or picker flag.
    let picture = PickedItem(
      PickedFile(data: DemoPictures.photo(1, width: 300, height: 200), name: "item", type: .data))
    await model.take([note, picture])
    model.text = "Look at this"
    let draft = model.composer.typed

    @MainActor func blocked(_ warning: PhotoWarning? = nil) async {
      if newThread {
        #expect(await model.askInNewThread(confirming: warning) == nil)
      } else {
        #expect(await !model.sendMessage(confirming: warning))
      }
    }
    await blocked()
    let cancelled = try #require(model.photoWarning)
    model.photoWarning = nil
    #expect(model.composer.typed == draft)
    await blocked()
    let changed = try #require(model.photoWarning)
    #expect(changed.id != cancelled.id)
    model.send(original: true, at: 1)
    await blocked(changed)
    #expect(model.isOriginal(at: 1))
    #expect(await demo.daemon.threads.count == before)
    #expect(try await workspace.store.outbox().isEmpty)
    #expect(await demo.daemon.taken.isEmpty)

    await blocked()
    let latest = try #require(model.photoWarning)
    #expect(latest.newThread == newThread)
    await blocked(cancelled)
    if newThread {
      #expect(await model.askInNewThread(confirming: latest) != nil)
    } else {
      #expect(await model.sendMessage(confirming: latest))
    }
    await blocked(latest)
    try await eventually("both files arrive") { await demo.daemon.taken.count == 2 }
    #expect(await demo.daemon.threads.count == before + (newThread ? 1 : 0))

    let again = ThreadModel(model.id, workspace: workspace)
    again.photoDefaults = try #require(UserDefaults(suiteName: suite))
    await again.take([photo(2)])
    #expect(await again.sendMessage())
    #expect(again.photoWarning == nil)
  }

  @Test func textAndFilesDoNotUseUpThePhotoWarning() async throws {
    let (_, workspace) = try await open()
    let model = try await model(workspace)
    let suite = UUID().uuidString
    model.photoDefaults = try #require(UserDefaults(suiteName: suite))
    defer { model.photoDefaults.removePersistentDomain(forName: suite) }
    await model.composer.hydrate()
    model.text = "hello"
    #expect(await model.sendMessage())
    await model.take([
      PickedItem(PickedFile(data: Data("note".utf8), name: "note.txt", type: .plainText))
    ])
    #expect(await model.sendMessage())
    await model.take([photo(1), photo(2)])
    #expect(await !model.sendMessage())
    #expect(model.photoWarning != nil && model.attachments.count == 2)
  }

  #if os(macOS)
    @Test func thePhotoWarningIsReadBeforeSend() throws {
      let words = Heard(PhotoWarningSheet(newThread: true, send: {}, cancel: {})).words
      let warning = try #require(words.firstIndex { $0.contains("cards or passwords") })
      let send = try #require(words.firstIndex { $0.contains("Send in a new thread") })
      #expect(warning < send)
      #expect(words.contains { $0.contains("Cancel") })
    }
  #endif

  @Test func twelvePhotosMakeOneMessageInTheirOrder() async throws {
    let (demo, workspace) = try await open()
    let model = try await model(workspace)
    let follow = try await running(model)
    defer { follow.cancel() }
    await model.take((0..<12).map { photo($0) })
    #expect(model.attachments.map(\.name) == (0..<12).map { "IMG_\($0).jpg" })
    #expect(model.problem == nil && model.canSend)
    // Nothing leaves before Send, whatever the device tells the others about the text.
    model.text = "which one?"
    try await Task.sleep(for: .milliseconds(50))
    #expect(await demo.daemon.taken.isEmpty)
    let before = await demo.daemon.messages.count
    await model.send()
    try await eventually("one message, and an answer") {
      await demo.daemon.messages.count(where: { $0.role == .owner && $0.blocks.count == 13 }) == 1
    }
    #expect(await demo.daemon.messages.count <= before + 2)
    #expect(await demo.daemon.taken.count == 12)
    #expect(model.attachments.isEmpty && model.composer.originals.isEmpty)
  }

  @Test func thirtyIsTheMost() async throws {
    let (_, workspace) = try await open()
    let model = try await model(workspace)
    let one = photo(1)
    await model.take(Array(repeating: one, count: 31))
    #expect(model.attachments.count == 30)
    #expect(model.problem == "One message takes 30 files at most.")
    await model.take([one])
    #expect(model.attachments.count == 30)
  }

  /// The same picture twice is two items, and the mark takes away the one it stands on.
  @Test func eachIsRemovedByItsPlace() async throws {
    let (_, workspace) = try await open()
    let model = try await model(workspace)
    await model.take([photo(1), photo(2), photo(1)])
    let same = model.attachments[0].blob
    #expect(model.attachments[2].blob == same)
    model.remove(at: 0)
    #expect(model.attachments.map(\.name) == ["IMG_2.jpg", "IMG_1.jpg"])
    try await eventually("the copy is still there") { await workspace.ownFile(same) != nil }
    model.remove(at: 1)
    try await eventually("nothing names it now") { await workspace.ownFile(same) == nil }
  }

  @Test func theOriginalGoesOnlyWhenAsked() async throws {
    let (demo, workspace) = try await open()
    let model = try await model(workspace)
    let follow = try await running(model)
    defer { follow.cancel() }
    let original = DemoPictures.photo(3, type: .heic)
    await model.take([
      PickedItem(PickedFile(data: original, name: "IMG_3.HEIC", type: .heic, isPhoto: true)),
      photo(4),
    ])
    #expect(model.hasOriginal(at: 0) && !model.isOriginal(at: 0))
    let copy = model.attachments[0].blob
    model.send(original: true, at: 0)
    #expect(model.isOriginal(at: 0) && model.attachments[0].name == "IMG_3.HEIC")
    #expect(model.attachments[0].mediaType == "image/heic")
    model.send(original: false, at: 0)
    #expect(model.attachments[0].blob == copy)
    model.send(original: true, at: 0)
    await model.send()
    // The message follows its files.
    try await eventually("it arrives") {
      await demo.daemon.messages.last { $0.role == .owner }?.blocks.count == 2
    }
    #expect(await demo.daemon.taken.count == 2)
    let sent = try #require(await demo.daemon.messages.last { $0.role == .owner })
    guard case .attachment(let file) = sent.blocks[0] else {
      Issue.record("\(sent.blocks)")
      return
    }
    #expect(await demo.daemon.blob(file.blob) == original)
    // The copy that did not go is not kept, and neither is the original of the other one.
    try await eventually("the copy is gone") { await workspace.ownFile(copy) == nil }
  }

  @Test func aLivePhotoSendsItsStillAndSaysSoOnce() async throws {
    let (_, workspace) = try await open()
    let model = try await model(workspace)
    await model.take([photo(1, isLive: true), photo(2, isLive: true)])
    #expect(model.leftOut == "The moving part of a live photo is not sent.")
    model.remove(at: 0)
    model.remove(at: 0)
    #expect(model.leftOut == nil)
  }

  /// One bad file is named, and the others stay.
  @Test func whatCannotBeReadIsSaidAndTheRestStays() async throws {
    let (_, workspace) = try await open()
    let model = try await model(workspace)
    let broken = PickedItem(
      PickedFile(data: Data("no photo".utf8), name: "a.jpg", type: .jpeg, isPhoto: true))
    await model.take([photo(1), broken, photo(2)])
    #expect(model.attachments.count == 2 && model.canSend)
    #expect(model.problem == "1 of 3 cannot be read.")
    // The same bytes from the files of the owner go as the file they are.
    await model.take([PickedItem(PickedFile(data: Data("x".utf8), name: "b.jpg", type: .jpeg))])
    #expect(model.attachments.last?.name == "b.jpg" && model.problem == nil)
  }

  /// A message whose files are still going up can come back into the composer, whole.
  @Test func aWaitingMessageIsTakenBack() async throws {
    let (demo, workspace) = try await open()
    let model = try await model(workspace)
    let follow = try await running(model)
    defer { follow.cancel() }
    await demo.daemon.turn { $0.line.isHeld = true }
    await model.take([photo(1), photo(2)])
    model.text = "look"
    let files = model.attachments
    await model.send()
    try await eventually("it waits") { model.content.outbox.count == 1 }
    try await eventually("half of each is up") { workspace.shares.bySha.values.contains(0.5) }
    model.text = "and this"
    await model.takeBack(try #require(model.content.outbox.first))
    #expect(model.text == "look\nand this" && model.attachments == files)
    try await eventually("nothing waits") { model.content.outbox.isEmpty }
    await demo.daemon.letFilesGo()
    try await Task.sleep(for: .milliseconds(50))
    #expect(await !demo.daemon.messages.contains { $0.role == .owner && $0.blocks.count > 1 })
    // It can go once more, and arrives once.
    await model.send()
    try await eventually("it arrives") {
      await demo.daemon.messages.count { $0.role == .owner && $0.blocks.count == 3 } == 1
    }
  }

  /// Those that are still being read will want a place in the message too (FP-19).
  @Test func whatIsBeingReadCountsWhenAMessageIsTakenBack() async throws {
    let (demo, workspace) = try await open()
    let model = try await model(workspace)
    let follow = try await running(model)
    defer { follow.cancel() }
    await demo.daemon.turn { $0.line.isHeld = true }
    await model.take([photo(1), photo(2)])
    await model.send()
    try await eventually("it waits") { model.content.outbox.count == 1 }
    let endless = PickedItem(isPhoto: true) {
      try await Task.sleep(for: .seconds(3600))
      throw PickedItem.Unreadable()
    }
    let reading = Task { await model.take(Array(repeating: endless, count: 29)) }
    try await eventually("they are read") { model.attaching == 29 }
    await model.takeBack(try #require(model.content.outbox.first))
    #expect(model.problem == "One message takes 30 files at most.")
    #expect(model.attachments.isEmpty && model.content.outbox.count == 1)
    model.composer.readings.map(\.id).reversed().forEach(model.composer.stopReading)
    await reading.value
    await model.takeBack(try #require(model.content.outbox.first))
    #expect(model.attachments.count == 2)
    await demo.daemon.letFilesGo()
  }

  @Test func theWordsBelowSayHowFarItIs() {
    let progress = WaitingMessage.progress
    #expect(progress([], [:]) == nil)
    #expect(progress(["a"], [:]) == "Sending")
    #expect(progress(["a"], ["a": 0.42]) == "Sending, 42%")
    #expect(progress(["a"], ["a": 1]) == nil)
    let twelve = (0..<12).map(String.init)
    #expect(progress(twelve, ["0": 1, "1": 1, "2": 0.9]) == "Sending 3 of 12")
    #expect(progress(["a", "a", "b"], ["a": 1]) == "Sending 2 of 2")
    #expect(progress(twelve, Dictionary(uniqueKeysWithValues: twelve.map { ($0, 1) })) == nil)
  }

  @Test func aPastedPictureGetsAName() {
    let place = URL(filePath: "/x/image.tmp")
    let name = PickedItem.name
    #expect(name(nil, .png, place) == "Picture.png")
    #expect(name("Plan", .pdf, place) == "Plan.pdf")
    #expect(name("notes.txt", .plainText, place) == "notes.txt")
    #expect(name("", .zip, URL(filePath: "/x/a.zip")) == "a.zip")
  }
}

@MainActor @Suite struct ViewerRows {
  private func card(_ name: String, _ number: Int) -> CardRecord {
    var samples = Samples(now: Date())
    samples.thread = "thr_01JZ0000000000000000000001"
    return samples.card(
      .file(FileCard(blob: String(repeating: "a", count: 64), name: name)), id: "crd_\(number)",
      state: .open)
  }

  @Test func picturesThatFollowEachOtherAreOneRow() {
    var content = ThreadContent()
    content.cards = ["a.png", "b.jpg", "c.svg", "d.webp", "e.pdf", "f.gif", "g.heic", "h.jpeg"]
      .enumerated().map { card($1, $0) }
    let rows = Timeline.rows(content).map { row in
      switch row {
      case .card: 1
      case .pictures(let cards): cards.count
      default: 0
      }
    }
    #expect(rows == [2, 1, 1, 1, 3])
  }

  @Test func aMessageKeepsItsOrderAndPutsItsPicturesTogether() {
    func file(_ name: String) -> MessageBlock {
      .attachment(AttachmentBlock(blob: name, name: name, mediaType: "", size: 1))
    }
    let parts = TalkPart.parts(of: [
      file("a.png"), file("b.png"), file("c.pdf"), file("d.png"),
      .text(TextBlock(text: "hi", inputKind: .typed)),
    ])
    #expect(parts.count == 4)
    guard case .pictures(let first) = parts[0], case .file(let paper) = parts[1],
      case .pictures(let last) = parts[2], case .words(let said) = parts[3]
    else {
      Issue.record("\(parts)")
      return
    }
    #expect(first.map(\.name) == ["a.png", "b.png"] && paper.name == "c.pdf" && last.count == 1)
    #expect(said.text == "hi")
  }

  @Test func aPictureThatWasLostStandsAsAFileThatSaysSo() {
    var lost = AttachmentBlock(blob: "b", name: "b.png", mediaType: "image/png", size: 1)
    lost.lost = true
    let there = AttachmentBlock(blob: "a", name: "a.png", mediaType: "image/png", size: 1)
    let parts = TalkPart.parts(of: [.attachment(there), .attachment(lost)])
    guard case .pictures(let shown)? = parts.first, case .file(let gone)? = parts.last else {
      Issue.record("\(parts)")
      return
    }
    #expect(shown.map(\.name) == ["a.png"] && gone.facts == "This file was lost")
  }
}

/// What a file is called says nothing about what it is, and only a few kinds are drawn (rules 12 and 13).
@Suite struct ViewerNeverDrawn {
  @Test func onlyRealPicturesAreDrawn() async {
    let svg = Data(#"<svg xmlns="http://www.w3.org/2000/svg"><script>x()</script></svg>"#.utf8)
    for data in [svg, Data("<html><img src=x></html>".utf8), DemoPictures.paper, Data()] {
      #expect(await Compat.talkPicture(data, longest: 300) == nil)
    }
    for type in [UTType.png, .jpeg, .heic, .gif, .tiff] {
      let data = DemoPictures.photo(1, width: 300, height: 200, type: type)
      #expect(await Compat.talkPicture(data, longest: 300) != nil, "\(type)")
    }
  }

  @Test func aNameAloneDrawsNothing() {
    for name in ["a.svg", "b.html", "c.js", "d.webarchive", "e"] {
      #expect(!ShownFile(name: name, blob: "").isPicture, "\(name)")
    }
  }

  @Test func whatIsTooLargeIsAFile() throws {
    let facts = try #require(PictureFacts(DemoPictures.photo(1, width: 300, height: 200)))
    #expect(facts.isDrawn(bytes: 20_000_000) && !facts.isDrawn(bytes: 20_000_001))
    // A small file that says it is a huge picture is not even opened up.
    let wide = try #require(
      PictureFacts(DemoPictures.photo(1, width: 10_000, height: 5_100, type: .png)))
    #expect(!wide.isDrawn(bytes: 1000))
  }
}
