import Foundation
import ImageIO
import SwiftUI
import Testing
import UniformTypeIdentifiers
import XinuCards
import XinuCompat
import XinuDemo
import XinuProtocol
import XinuStore
import XinuSync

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
  private func prepared(
    _ data: Data, _ type: UTType, name: String = "IMG_1.HEIC"
  ) async throws -> Preparation.Prepared {
    try #require(await Preparation.copy(of: PickedFile(data: data, name: name, type: type)))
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
      #expect(await Preparation.copy(of: PickedFile(data: data, name: "x", type: type)) == nil)
    }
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
    #expect(model.attachments.isEmpty && model.originals.isEmpty)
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

  @Test func theWordsBelowSayHowFarItIs() {
    let progress = WaitingMessage.progress
    #expect(progress([], [:]) == nil)
    #expect(progress(["a"], [:]) == "Sending")
    #expect(progress(["a"], ["a": 0.42]) == "Sending, \(0.42.formatted(.percent))")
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
      case .pictures(let last) = parts[2], case .words("hi") = parts[3]
    else {
      Issue.record("\(parts)")
      return
    }
    #expect(first.map(\.name) == ["a.png", "b.png"] && paper.name == "c.pdf" && last.count == 1)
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
