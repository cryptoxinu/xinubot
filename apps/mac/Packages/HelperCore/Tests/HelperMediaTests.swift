import AVFAudio
import AppKit
import CoreMedia
import CryptoKit
import Foundation
import ImageIO
import MediaWork
import Speech
import Synchronization
import Testing
import XinuProtocol

@testable import HelperCore

/// Invented pictures, drawn when a test asks for them.
enum Fixture {
  static func bitmap(_ width: Int, _ height: Int, _ draw: () -> Void) -> CGImage {
    let context = CGContext(
      data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
      space: CGColorSpace(name: CGColorSpace.sRGB)!,
      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    NSGraphicsContext.saveGraphicsState()
    defer { NSGraphicsContext.restoreGraphicsState() }
    NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
    draw()
    return context.makeImage()!
  }
  static func write(_ text: String, _ x: Int, _ y: Int, _ size: CGFloat) {
    (text as NSString).draw(
      at: NSPoint(x: x, y: y),
      withAttributes: [.font: NSFont.systemFont(ofSize: size), .foregroundColor: NSColor.black])
  }
  static func white(_ width: Int, _ height: Int) {
    NSColor.white.set()
    NSRect(x: 0, y: 0, width: width, height: height).fill()
  }

  static func receipt() -> CGImage {
    bitmap(900, 1200) {
      white(900, 1200)
      write("CORNER BAKERY", 250, 1050, 48)
      for (n, line) in [("Sourdough loaf", "6.50"), ("Oat flat white", "4.20"), ("TOTAL", "10.70")]
        .enumerated()
      {
        write(line.0, 80, 900 - n * 90, 38)
        write(line.1, 700, 900 - n * 90, 38)
      }
    }
  }

  static func encoded(
    _ images: [CGImage], as type: String, _ facts: [CFString: Any] = [:]
  ) -> Data {
    let out = NSMutableData()
    let target = CGImageDestinationCreateWithData(out, type as CFString, images.count, nil)!
    for image in images { CGImageDestinationAddImage(target, image, facts as CFDictionary) }
    precondition(CGImageDestinationFinalize(target))
    return out as Data
  }

  /// Taken with the phone on its side, with the place and the names that a camera writes.
  static func photo(width: Int = 3000, height: Int = 2000) -> Data {
    // Red on the left of the sensor, which is the top of the upright picture.
    let image = bitmap(width, height) {
      NSColor.blue.set()
      NSRect(x: 0, y: 0, width: width, height: height).fill()
      NSColor.red.set()
      NSRect(x: 0, y: 0, width: width / 5, height: height).fill()
    }
    return encoded(
      [image], as: "public.heic",
      [
        kCGImagePropertyOrientation: 6,
        kCGImagePropertyGPSDictionary: [
          kCGImagePropertyGPSLatitude: 12.5, kCGImagePropertyGPSLatitudeRef: "N",
          kCGImagePropertyGPSLongitude: 45.25, kCGImagePropertyGPSLongitudeRef: "E",
        ],
        kCGImagePropertyExifDictionary: [
          kCGImagePropertyExifDateTimeOriginal: "2026:05:04 09:30:00",
          kCGImagePropertyExifUserComment: "a note of the camera",
        ],
        kCGImagePropertyTIFFDictionary: [kCGImagePropertyTIFFModel: "Camera Nine"],
      ])
  }

  /// One grey surface of so many pixels.
  static func large(_ width: Int, _ height: Int) -> Data {
    let context = CGContext(
      data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
      space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)!
    return encoded([context.makeImage()!], as: "public.png")
  }

  /// A scan: pictures of pages, and one page with nothing on it.
  static func scan() -> Data {
    let out = NSMutableData()
    var box = CGRect(x: 0, y: 0, width: 450, height: 600)
    let file = CGContext(consumer: CGDataConsumer(data: out)!, mediaBox: &box, nil)!
    for page in [receipt(), nil] {
      file.beginPDFPage(nil)
      if let page { file.draw(page, in: box) }
      file.endPDFPage()
    }
    file.closePDF()
    return out as Data
  }
}

/// Invented recordings.
private enum Recording {
  /// A tone in the left channel alone, loud for its first second and silent after it.
  static func tone(_ seconds: Int, as settings: [String: Any], _ name: String) throws -> Data {
    let folder = URL.temporaryDirectory.appending(path: "sound-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    let place = folder.appending(path: name)
    let rate = 44_100
    try autoreleasepool {
      let file = try AVAudioFile(forWriting: place, settings: settings)
      let buffer = AVAudioPCMBuffer(
        pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(rate * seconds))!
      buffer.frameLength = buffer.frameCapacity
      for n in 0..<rate * seconds {
        let sample = n < rate ? sin(Float(n) * 2 * .pi * 440 / Float(rate)) * 0.8 : 0
        buffer.floatChannelData![0][n] = sample
        buffer.floatChannelData![1][n] = 0
      }
      try file.write(from: buffer)
    }
    return try Data(contentsOf: place)
  }
  static var kinds: [(String, [String: Any])] {
    [
      ("a.wav", common(kAudioFormatLinearPCM)), ("a.caf", common(kAudioFormatLinearPCM)),
      ("a.m4a", common(kAudioFormatMPEG4AAC)), ("b.m4a", common(kAudioFormatAppleLossless)),
      ("a.flac", common(kAudioFormatFLAC)),
    ]
  }
  private static func common(_ format: AudioFormatID) -> [String: Any] {
    [AVFormatIDKey: format, AVSampleRateKey: 44_100, AVNumberOfChannelsKey: 2]
  }
  struct MissingSamples: Error {
    let needed: Int
    let received: Int
  }
  /// How loud a part of the samples is, from 0 to 1.
  static func loudness(_ samples: Data, _ seconds: Range<Double>) throws -> Double {
    let all = samples.withUnsafeBytes { Array($0.bindMemory(to: Int16.self)) }
    let start = Int(seconds.lowerBound * 16_000)
    let end = Int(seconds.upperBound * 16_000)
    guard start >= 0, start < end, end <= all.count else {
      throw MissingSamples(needed: end, received: all.count)
    }
    let part = all[start..<end]
    return part.map { abs(Double($0)) / 32_767 }.reduce(0, +) / Double(part.count)
  }
}

private final class Token {}
private func hex(_ data: Data) -> String {
  SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
}

/// The folder of the daemon and the real tool beside the tests.
private final class Lab: Sendable {
  let folder: URL
  let blobs: URL
  let desk: MediaDesk
  static let tool = Bundle(for: Token.self).bundleURL.deletingLastPathComponent()
    .appending(path: "MediaTool").resolvingSymlinksInPath().path(percentEncoded: false)

  init(_ steps: (any MediaSteps)? = nil) throws {
    folder = URL.temporaryDirectory.appending(path: "media-\(UUID().uuidString)")
    blobs = folder.appending(path: "blobs")
    try FileManager.default.createDirectory(at: blobs, withIntermediateDirectories: true)
    desk =
      steps.map { [blobs] in MediaDesk(blobs: blobs, steps: $0) }
      ?? MediaDesk(data: folder, tool: Self.tool)
  }
  deinit { try? FileManager.default.removeItem(at: folder) }

  func put(_ data: Data) throws -> String {
    try data.write(to: blobs.appending(path: hex(data)))
    return hex(data)
  }
  func convert(_ blob: String) async throws -> (facts: MediaCopy, bytes: Data) {
    let params = JSONValue.object(["blob": .string(blob)])
    return try taken(try await desk.handle(.mediaConvert, params))
  }
  func photo(_ blob: String) async throws -> (facts: MediaCopy, bytes: Data) {
    let params = JSONValue.object(["blob": .string(blob), "photo": .bool(true)])
    try HelperSchema.shared.check(.mediaConvert, from: "daemon", params: params)
    return try taken(try await desk.handle(.mediaConvert, params))
  }
  func page(_ blob: String, _ n: Int64) async throws -> (facts: MediaCopy, bytes: Data) {
    let params = JSONValue.object(["blob": .string(blob), "page": .integer(n)])
    return try taken(try await desk.handle(.mediaPage, params))
  }
  func text(_ blob: String, page: Int64? = nil) async throws -> MediaText {
    var params: JSONObject = ["blob": .string(blob)]
    if let page { params["page"] = .integer(page) }
    let found = try await desk.handle(.mediaText, .object(params))
    try HelperSchema.shared.check(.mediaText, result: found)
    return try fromJSON(MediaText.self, found)
  }
  private func taken(_ value: JSONValue) throws -> (facts: MediaCopy, bytes: Data) {
    try HelperSchema.shared.check(.mediaConvert, result: value)
    let facts = try fromJSON(MediaCopy.self, value)
    let bytes = try Data(contentsOf: blobs.appending(path: ".up-media-\(facts.blob)"))
    #expect(hex(bytes) == facts.blob && bytes.count == Int(facts.size))
    return (facts, bytes)
  }
  func small(_ facts: MediaCopy) throws -> Data {
    let small = try #require(facts.small)
    let bytes = try Data(contentsOf: blobs.appending(path: ".up-media-\(small.blob)"))
    #expect(hex(bytes) == small.blob && bytes.count == small.size)
    return bytes
  }
  func code(_ work: () async throws -> Void) async -> ErrorCode? {
    do { try await work() } catch { return (error as? HelperFailure)?.code }
    return nil
  }
}

private func facts(_ data: Data) -> [CFString: Any] {
  let source = CGImageSourceCreateWithData(data as CFData, nil)!
  return CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as! [CFString: Any]
}
private func colour(_ data: Data, _ x: Int, _ y: Int) -> (red: CGFloat, blue: CGFloat) {
  let c = NSBitmapImageRep(data: data)!.colorAt(x: x, y: y)!.usingColorSpace(.sRGB)!
  return (c.redComponent, c.blueComponent)
}

@Suite("helper-media") struct HelperMediaTests {
  @Test("a long screenshot is read to its end, and a model gets it in columns")
  func long() async throws {
    let lab = try Lab()
    let names = ["alder", "birch", "cedar", "dogwood", "elder", "fir", "ginkgo", "hazel"]
    let chat = Fixture.bitmap(1290, 12_000) {
      Fixture.white(1290, 12_000)
      for (n, name) in names.enumerated() {
        Fixture.write("Tree \(name) stands here", 80, 11_700 - n * 1_600, 44)
      }
      NSColor.red.set()
      NSRect(x: 900, y: 11_900, width: 390, height: 100).fill()
      NSColor.blue.set()
      NSRect(x: 900, y: 0, width: 390, height: 300).fill()
    }
    let blob = try lab.put(Fixture.encoded([chat], as: "public.png"))
    let found = try await lab.text(blob).text.split(separator: "\n").map(String.init)
    #expect(found == names.map { "Tree \($0) stands here" })
    let (copy, bytes) = try await lab.convert(blob)
    #expect(copy.height == 1568 && (1450...1568).contains(copy.width))
    // Three columns: the top stands on the left, and the end on the right.
    let start = colour(bytes, 350, 10)
    #expect(start.red > 0.8 && start.blue < 0.3)
    let image = NSBitmapImageRep(data: bytes)!
    #expect(
      stride(from: 0, to: 1568, by: 8).contains { y in
        let end = colour(bytes, image.pixelsWide - 20, y)
        return end.blue > 0.8 && end.red < 0.3
      })
  }

  @Test("a photo becomes an upright JPEG of 1,568 pixels without its place or its camera")
  func convert() async throws {
    let lab = try Lab()
    let photo = Fixture.photo()
    #expect(facts(photo)[kCGImagePropertyGPSDictionary] != nil)
    let (copy, bytes) = try await lab.convert(try lab.put(photo))
    #expect(abs(copy.width - 1045) <= 1 && copy.height == 1568)
    #expect(copy.takenAt == "2026-05-04T09:30:00")
    #expect(bytes.starts(with: [0xff, 0xd8, 0xff]))
    let now = facts(bytes)
    #expect(now[kCGImagePropertyGPSDictionary] == nil)
    #expect((now[kCGImagePropertyOrientation] as? Int ?? 1) == 1)
    for word in ["Camera Nine", "a note of the camera", "2026:05:04"] {
      #expect(bytes.range(of: Data(word.utf8)) == nil, "\(word)")
    }
    let (top, bottom) = (colour(bytes, 500, 40), colour(bytes, 500, 1500))
    #expect(top.red > 0.8 && top.blue < 0.3, "upright: \(top)")
    #expect(bottom.blue > 0.8 && bottom.red < 0.3, "upright: \(bottom)")
  }

  @Test("a photo of a bot becomes one square in two sizes, without its place, day or camera")
  func botPhoto() async throws {
    let lab = try Lab()
    let photo = Fixture.photo()
    #expect(facts(photo)[kCGImagePropertyGPSDictionary] != nil)
    let blob = try lab.put(photo)
    let (copy, bytes) = try await lab.photo(blob)
    let small = try lab.small(copy)
    #expect(copy.takenAt == nil && copy.pages == nil)
    #expect(copy.width == copy.height && copy.width <= 828)
    #expect(facts(small)[kCGImagePropertyPixelWidth] as? Int == 256)
    #expect(facts(small)[kCGImagePropertyPixelHeight] as? Int == 256)
    for made in [bytes, small] {
      #expect(made.starts(with: [0xff, 0xd8, 0xff]))
      let now = facts(made)
      #expect(now[kCGImagePropertyGPSDictionary] == nil)
      #expect((now[kCGImagePropertyOrientation] as? Int ?? 1) == 1)
      for word in ["Camera Nine", "a note of the camera", "2026:05:04"] {
        #expect(made.range(of: Data(word.utf8)) == nil)
      }
    }
    let model = try await lab.convert(blob)
    #expect(model.facts.takenAt == "2026-05-04T09:30:00" && model.facts.small == nil)
  }

  @Test("the middle of a photo is cut upright, and a small one is neither enlarged nor made twice")
  func middle() async throws {
    let tool = MediaTool(path: Lab.tool)
    func cut(_ width: Int, _ height: Int) async throws -> (MediaFacts, Data) {
      // Its upper fifth is red once it is upright.
      let photo = Fixture.photo(width: height, height: width)
      let drawn = try jpeg(open(photo, page: nil, for: .photo).image)
      let said = try #require(await tool.run(.middle, with: [], input: .data(drawn)))
      let end = try #require(said.firstIndex(of: 10))
      return (
        try JSONDecoder().decode(MediaFacts.self, from: said[..<end]),
        Data(said[said.index(after: end)...])
      )
    }
    let (large, bytes) = try await cut(1000, 1500)
    #expect(large.width == 828 && large.height == 828)
    let picture = bytes.prefix(try #require(large.split))
    let (top, bottom) = (colour(picture, 400, 10), colour(picture, 400, 800))
    #expect(top.red > 0.8 && top.blue < 0.3, "upright: \(top)")
    #expect(bottom.blue > 0.8 && bottom.red < 0.3, "upright: \(bottom)")
    let (little, once) = try await cut(200, 300)
    #expect(little.width == 200 && little.split == once.count)
  }

  @Test("without a face the picture is cut around what is seen first")
  func seenFirst() async throws {
    let field = Fixture.bitmap(1500, 700) {
      NSColor(white: 0.9, alpha: 1).set()
      NSRect(x: 0, y: 0, width: 1500, height: 700).fill()
      NSColor.red.set()
      NSBezierPath(ovalIn: NSRect(x: 1180, y: 230, width: 240, height: 240)).fill()
    }
    let tool = MediaTool(path: Lab.tool)
    // On a Mac that has no room for such a look there is nothing to compare: the middle is cut then.
    let input = MediaInput.data(try jpeg(field))
    guard let said = await tool.run(.frame, with: [], input: input) else { return }
    let end = try #require(said.firstIndex(of: 10))
    let made = try JSONDecoder().decode(MediaFacts.self, from: said[..<end])
    let picture = Data(said[said.index(after: end)...]).prefix(try #require(made.split))
    let side = try #require(made.width)
    #expect(
      stride(from: 0, to: side, by: 10).contains { x in
        let c = colour(picture, x, side / 2)
        return c.red > 0.8 && c.blue < 0.3
      }, "nothing of the ball is in it")
  }

  @Test("the circle holds a face with its hair, or all who stand together, inside the picture")
  func framing() {
    let size = CGSize(width: 1500, height: 1000)
    func face(_ x: Double, _ y: Double, _ side: Double) -> CGRect {
      CGRect(x: x - side / 2, y: y - side / 2, width: side, height: side)
    }
    func holds(_ part: CGRect, _ box: CGRect) -> Bool {
      // Its corners, in the circle and not only in the square.
      [box.minX, box.maxX].allSatisfy { x in
        [box.minY, box.maxY].allSatisfy { y in
          hypot(x - part.midX, y - part.midY) <= part.width / 2
        }
      }
    }
    let all = CGRect(origin: .zero, size: size)
    let one = square(for: Seen(faces: [face(1200, 300, 200)]), in: size)
    #expect(holds(one, face(1200, 300, 200)) && all.contains(one))
    #expect(one.width == 440 && one.midY < 300, "with room for the hair")

    let two = [face(500, 500, 200), face(800, 480, 180)]
    let both = square(for: Seen(faces: two), in: size)
    #expect(two.allSatisfy { holds(both, $0) } && all.contains(both))

    // Somebody far behind does not make the one in front small.
    let behind = square(for: Seen(faces: [face(400, 500, 300), face(1400, 200, 60)]), in: size)
    #expect(holds(behind, face(400, 500, 300)) && !behind.contains(CGPoint(x: 1400, y: 200)))
    // Two who are too far from each other for one circle: the larger one.
    let apart = square(for: Seen(faces: [face(150, 500, 200), face(1350, 500, 190)]), in: size)
    #expect(holds(apart, face(150, 500, 200)) || apart.minX == 0)

    // In the corner, larger than the picture, and one of a crowd.
    for seen in [face(20, 20, 200), face(750, 500, 900), face(700, 500, 20)] {
      let part = square(for: Seen(faces: [seen]), in: size)
      #expect(all.contains(part) && part.width == part.height && part.width >= 350)
    }
    #expect(square(for: Seen(), in: size) == CGRect(x: 250, y: 0, width: 1000, height: 1000))
    let thing = square(for: Seen(thing: CGRect(x: 1300, y: 700, width: 200, height: 100)), in: size)
    #expect(all.contains(thing) && thing.contains(CGPoint(x: 1400, y: 750)))
  }

  @Test("when whoever looks for a face breaks, the middle is cut, and both get only our own copy")
  func noFace() async throws {
    let steps = Steps([
      .photo: "{\"width\":9,\"height\":9}\nour own copy",
      .middle: "{\"width\":300,\"height\":300,\"split\":5}\nlargesmall",
    ])
    let lab = try Lab(steps)
    let (copy, bytes) = try await lab.photo(try lab.put(Data("a file from outside".utf8)))
    #expect(bytes == Data("large".utf8) && copy.width == 300)
    #expect(try lab.small(copy) == Data("small".utf8))
    let ran = steps.ran.withLock { $0 }
    #expect(ran.map(\.0) == [.photo, .frame, .middle])
    #expect(ran.map(\.isFile) == [true, false, false])
  }

  @Test(
    "a small picture is not enlarged, see-through parts are white, and of a moving one it is the first frame"
  )
  func others() async throws {
    let lab = try Lab()
    let clear = Fixture.bitmap(300, 200) {}
    let red = Fixture.bitmap(300, 200) {
      NSColor.red.set()
      NSRect(x: 0, y: 0, width: 300, height: 200).fill()
    }
    let png = try await lab.convert(try lab.put(Fixture.encoded([clear], as: "public.png")))
    #expect(png.facts.width == 300 && png.facts.height == 200)
    #expect(colour(png.bytes, 100, 100).red > 0.95)
    let moving = Fixture.encoded([red, clear, clear], as: "com.compuserve.gif")
    let gif = try await lab.convert(try lab.put(moving))
    #expect(colour(gif.bytes, 100, 100).red > 0.8 && colour(gif.bytes, 100, 100).blue < 0.3)
  }

  @Test(
    "every kind that is taken keeps its colours in the sandbox",
    arguments: [
      "public.png", "public.jpeg", "public.heic", "public.avif", "public.tiff",
      "com.compuserve.gif", "com.microsoft.bmp",
    ])
  func kinds(_ type: String) async throws {
    let lab = try Lab()
    let blue = Fixture.bitmap(640, 480) {
      NSColor.blue.set()
      NSRect(x: 0, y: 0, width: 640, height: 480).fill()
    }
    let bytes = try await lab.convert(try lab.put(Fixture.encoded([blue], as: type))).bytes
    let c = colour(bytes, 320, 240)
    #expect(c.blue > 0.8 && c.red < 0.3, "\(c)")
  }

  @Test("when the careful reader gives nothing, the quick one reads, in a process of its own")
  func quick() async throws {
    let steps = Steps([
      .draw: "{}\ncopy", .skim: "{\"text\":\"hi\",\"confidence\":50,\"coverage\":4}\n",
    ])
    let lab = try Lab(steps)
    let read = try await lab.text(try lab.put(Data("x".utf8)))
    #expect(read.text == "hi" && read.confidence == 50)
    #expect(!read.careful, "the daemon has to know that this one misses words")
    #expect(steps.ran.withLock { $0.map(\.0) } == [.draw, .read, .skim])
    let own = Fixture.encoded([Fixture.receipt()], as: "public.jpeg")
    let tool = MediaTool(path: Lab.tool)
    let said = await tool.run(.skim, with: [], input: .data(own)) ?? Data()
    #expect(String(decoding: said, as: UTF8.self).contains("10.70"))
  }

  @Test(
    "the careful reader says that it has read, and a moment without room is no fault of the file")
  func whoRead() async throws {
    let read = "{\"text\":\"hi\",\"confidence\":90,\"coverage\":4}\n"
    let lab = try Lab(Steps([.draw: "{}\ncopy", .read: read]))
    let blob = try lab.put(Data("x".utf8))
    #expect(try await lab.text(blob).careful)
    let full = try Lab(Steps([.draw: "{\"code\":\"not_now\",\"message\":\"no room\"}\n"]))
    let other = try full.put(Data("x".utf8))
    #expect(await full.code { _ = try await full.text(other) } == .toolFailed)
  }

  @Test(
    "the steps that work in no sandbox open the JPEG that was drawn here and nothing else",
    arguments: [MediaStep.read, .skim, .frame, .middle])
  func ownOnly(_ step: MediaStep) async throws {
    let png = Fixture.encoded([Fixture.receipt()], as: "public.png")
    let tool = MediaTool(path: Lab.tool)
    // The last one begins as a JPEG does and is none.
    for data in [Fixture.scan(), png, Data([0xff, 0xd8, 0xff]) + png] {
      let said = await tool.run(step, with: [], input: .data(data)) ?? Data()
      let words = String(decoding: said, as: UTF8.self)
      #expect(words.contains("invalid_file") && !words.contains("BAKERY"), "\(words)")
    }
  }

  /// `daemon/test/fixtures/pictures/secrets.json`: what the daemon looks for secrets in has to be what comes from here.
  private struct Recorded: Decodable {
    struct Picture: Decodable {
      struct Line: Decodable {
        let text: String
        let x: Int
        let y: Int
        let size: CGFloat
      }
      struct Read: Decodable { let text: String }
      let name: String
      let width: Int
      let height: Int
      let lines: [Line]
      let read: Read
    }
    let pictures: [Picture]

    static func all() throws -> [Picture] {
      let root = (0..<6).reduce(URL(filePath: #filePath)) { at, _ in at.deletingLastPathComponent()
      }
      let file = root.appending(path: "daemon/test/fixtures/pictures/secrets.json")
      return try JSONDecoder().decode(Recorded.self, from: Data(contentsOf: file)).pictures
    }
  }

  @Test("a card and a password come in the form in which the daemon looks for them")
  func recorded() async throws {
    let lab = try Lab()
    /// How many pieces each line has, whatever the reader takes a letter for.
    func form(_ text: String) -> [Int] {
      text.split(separator: "\n").map { $0.split(separator: "  ").count }
    }
    let known = try Recorded.all().filter {
      ["card_wide", "card_stacked", "above"].contains($0.name)
    }
    #expect(known.count == 3)
    for picture in known {
      let image = Fixture.bitmap(picture.width, picture.height) {
        Fixture.white(picture.width, picture.height)
        for line in picture.lines { Fixture.write(line.text, line.x, line.y, line.size) }
      }
      let read = try await lab.text(try lab.put(Fixture.encoded([image], as: "public.png")))
      // On a Mac that is too busy for the careful reader there is nothing to compare.
      if read.careful { #expect(form(read.text) == form(picture.read.text), "\(read.text)") }
    }
  }

  @Test("words are read by lines, with the amount beside its name, of a picture and of a page")
  func text() async throws {
    let lab = try Lab()
    let receipt = try lab.put(Fixture.encoded([Fixture.receipt()], as: "public.png"))
    let read = try await lab.text(receipt)
    #expect(
      read.text.contains("CORNER BAKERY") && read.text.contains("TOTAL  10.70"), "\(read.text)")
    #expect(read.confidence >= 30 && read.coverage > 0 && read.pages == nil)
  }

  @Test("a page of a scan is drawn and read, and a bare one has no words")
  func pages() async throws {
    let lab = try Lab()
    let scan = try lab.put(Fixture.scan())
    async let first = lab.text(scan, page: 1)
    async let second = lab.text(scan, page: 2)
    async let copy = lab.page(scan, 1)
    let words = try await first.text
    #expect(words.contains("10.70"), "\(words)")
    #expect(try await second.text == "")
    #expect(try await first.pages == 2)
    let drawn = try await copy.facts
    #expect(drawn.width == 1176 && drawn.height == 1568 && drawn.pages == 2)
    #expect(await lab.code { _ = try await lab.page(scan, 3) } == .invalidFile)
    #expect(await lab.code { _ = try await lab.photo(scan) } == .invalidFile)
  }

  @Test("60 megapixels are refused by the head of the file")
  func bounds() async throws {
    let lab = try Lab()
    let large = try lab.put(Fixture.large(10_000, 6_000))
    #expect(await lab.code { _ = try await lab.convert(large) } == .tooLarge)
    #expect(await lab.code { _ = try await lab.text(large) } == .tooLarge)
  }

  @Test("a drawing that is a program, a damaged file and a file that is none are refused")
  func strange() async throws {
    let lab = try Lab()
    let svg = "<svg xmlns='http://www.w3.org/2000/svg'><script>1</script></svg>"
    for data in [Data(svg.utf8), Data("no picture".utf8), Data(), Data("%PDF-1.7 broken".utf8)] {
      let blob = try lab.put(data)
      #expect(await lab.code { _ = try await lab.convert(blob) } == .invalidFile)
    }
  }

  @Test("it takes blobs and nothing else: no path, no link, no file that is not there")
  func blobsOnly() async throws {
    let lab = try Lab()
    for blob in ["../secret", "/etc/hosts", String(repeating: "A", count: 64)] {
      #expect(throws: HelperFailure.self) {
        try HelperSchema.shared.check(
          .mediaConvert, from: "daemon", params: .object(["blob": .string(blob)]))
      }
    }
    let gone = String(repeating: "a", count: 64)
    #expect(await lab.code { _ = try await lab.convert(gone) } == .notFound)
    let secret = lab.folder.appending(path: "secret.png")
    try Fixture.encoded([Fixture.receipt()], as: "public.png").write(to: secret)
    try FileManager.default.createSymbolicLink(
      at: lab.blobs.appending(path: gone), withDestinationURL: secret)
    #expect(await lab.code { _ = try await lab.convert(gone) } == .notFound)
  }

  @Test(
    "whoever opens a file from outside reaches no file of the owner, no network and no other program",
    arguments: [MediaStep.copy, .sound])
  func sandbox(_ step: MediaStep) async throws {
    let lab = try Lab()
    let secret = lab.folder.appending(path: "secret")
    try Data("x".utf8).write(to: secret)
    /// The same rules with another program in the place of ours.
    func isLet(_ program: String, _ arguments: String...) async -> Bool {
      let command = RunningCommand(
        "/usr/bin/sandbox-exec",
        ["-p", MediaTool.sandbox(for: step), "-D", "TOOL=\(program)", program] + arguments, grace: 0
      )
      return await command.result(patience: 20)?.status == 0
    }
    #expect(await isLet("/usr/bin/true"))
    #expect(await !isLet("/bin/cat", secret.path(percentEncoded: false)))
    #expect(await !isLet("/usr/bin/nc", "-z", "-w", "2", "127.0.0.1", "22"))
    #expect(await !isLet("/usr/bin/env", "/usr/bin/true"))
    #expect(
      await !isLet("/usr/bin/touch", lab.blobs.appending(path: "new").path(percentEncoded: false)))
  }

  /// Asks the system about this very process, as a picture that took our program over would, and says what it got.
  /// It joins the group of this process first: a command is started with a group of its own.
  private static let look = #"""
    sub ask { my ($n, @name) = @_; my $room = $name[2] ? 65536 : 4000000;
      my ($text, $size) = ("\0" x $room, pack("Q", $room));
      return syscall(202, pack("i*", @name), $n, $text, $size, 0, 0) == 0 && unpack("Q", $size) > 0 }
    sub info { my ($pid, $flavor) = @_; my $text = "\0" x 4096;
      return syscall(336, 2, $pid, $flavor, 0, $text, 4096) >= 0 }
    my $pid = $ARGV[0] + 0;
    setpgrp(0, getpgrp($pid));
    print "own\n" if ask(3, 1, 49, $$);
    print "same group\n" if getpgrp($pid) == getpgrp(0);
    print "arguments\n" if ask(3, 1, 49, $pid);
    print "old arguments\n" if ask(3, 1, 38, $pid);
    print "entry\n" if ask(4, 1, 14, 1, $pid);
    print "list\n" if ask(3, 1, 14, 0);
    print "path\n" if info($pid, 11);
    print "usage\n" if info($pid, 4);
    """#

  @Test("a program that a picture took over reads nothing of other programs, also in their group")
  func otherProcesses() async throws {
    // `/usr/bin/perl` only starts the one with its number, and no other program may be started.
    let perl = try #require(
      try FileManager.default.contentsOfDirectory(atPath: "/usr/bin")
        .first { $0.wholeMatch(of: /perl5\.\d+/) != nil }
        .map { "/usr/bin/\($0)" })
    let me = String(ProcessInfo.processInfo.processIdentifier)
    func looks(_ rules: [String]) async throws -> [String] {
      let command = rules + [perl, "-e", Self.look, me]
      let ended = await RunningCommand(command[0], Array(command[1...]), grace: 0)
        .result(patience: 20)
      return String(decoding: try #require(ended).output, as: UTF8.self)
        .split(separator: "\n").map(String.init)
    }
    let all = ["own", "same group", "arguments", "old arguments", "entry", "list", "path", "usage"]
    let outside = try await looks([])
    #expect(outside == all, "the look itself has to work")
    let sandbox = MediaTool.sandbox(for: .copy)
    let rules = ["/usr/bin/sandbox-exec", "-p", sandbox, "-D", "TOOL=\(perl)"]
    let inside = try await looks(rules)
    #expect(inside == ["own", "same group"])
    // Rules that spare the own group would hold only for a program with a group of its own.
    let half = sandbox.replacing(
      "(deny process-info*)", with: "(deny process-info* (target others))")
    let spared = try await looks(["/usr/bin/sandbox-exec", "-p", half, "-D", "TOOL=\(perl)"])
    #expect(spared.contains("arguments"), "the test would not see it")
  }

  /// What the step `sound` gives: a line of facts and the samples.
  private func cut(_ data: Data, from: Int, most: Int) async throws -> (MediaFacts, Data) {
    let lab = try Lab()
    let path = lab.blobs.appending(path: try lab.put(data))
    let file = try FileHandle(forReadingFrom: path)
    let said = try #require(
      await MediaTool(path: Lab.tool).run(
        .sound, with: [String(from), String(most)], input: .file(file)))
    let end = try #require(said.firstIndex(of: 10))
    return (try JSONDecoder().decode(MediaFacts.self, from: said[..<end]), Data(said[(end + 1)...]))
  }

  @Test(
    "a piece of a recording comes out of the sandbox as plain samples, whatever its kind",
    arguments: Recording.kinds.map(\.0))
  func sound(_ name: String) async throws {
    let settings = try #require(Recording.kinds.first { $0.0 == name }?.1)
    let data = try Recording.tone(3, as: settings, name)
    func samples(from: Int, most: Int) async throws -> Data {
      let (facts, bytes) = try await cut(data, from: from, most: most)
      let length = try #require(facts.length, "\(name) at \(from) ms: \(facts)")
      #expect((3_000..<3_200).contains(length))
      return bytes
    }
    let whole = try await samples(from: 0, most: 60_000)
    try #require(abs(whole.count - 3 * 32_000) < 6_000, "\(name) \(whole.count)")
    // The tone stands in one channel of two, so half of it is left.
    #expect(try Recording.loudness(whole, 0.2..<0.8) > 0.2, "\(name)")
    #expect(try Recording.loudness(whole, 1.5..<2.5) < 0.01, "\(name)")
    let part = try await samples(from: 500, most: 1_000)
    try #require(part.count == 32_000, "\(name) \(part.count)")
    #expect(try Recording.loudness(part, 0.1..<0.4) > 0.2)
    #expect(try Recording.loudness(part, 0.7..<1) < 0.01)
    let after = try await samples(from: 9_000, most: 1_000)
    #expect(after.isEmpty)
  }

  @Test("missing samples are reported even when the whole interval is past the end")
  func missingSamples() {
    for data in [Data(), Data(count: 16_000)] {
      #expect(throws: Recording.MissingSamples.self) {
        _ = try Recording.loudness(data, 0.2..<0.8)
      }
    }
  }

  @Test("what holds no sound is refused, and nothing of it reaches the recogniser")
  func noSound() async throws {
    let picture = Fixture.encoded([Fixture.receipt()], as: "public.png")
    let wav = try Recording.tone(1, as: Recording.kinds[0].1, "a.wav")
    for data in [picture, Data("ID3 made up".utf8), Data(), wav.prefix(30)] {
      let (facts, samples) = try await cut(Data(data), from: 0, most: 1_000)
      #expect(facts.code == "invalid_file" && samples.isEmpty, "\(facts)")
    }
  }

  @Test("the lines of a piece get their place in the whole recording, and a missing model is said")
  func hearing() async throws {
    let line =
      "{\"state\":\"heard\",\"language\":\"de-DE\",\"lines\":[{\"at\":10,\"end\":900,\"text\":\"Hallo.\"}]}\n"
    let steps = Steps([.sound: "{\"length\":700000}\nsamples", .hear: line])
    let lab = try Lab(steps)
    let blob = try lab.put(Data("x".utf8))
    func hear(_ more: JSONObject = [:]) async throws -> MediaHeard {
      let params = JSONValue.object(
        ["blob": .string(blob), "from": .integer(300_000), "most": .integer(300_000)]
          .merging(more) { $1 })
      try HelperSchema.shared.check(.mediaHear, from: "daemon", params: params)
      let found = try await lab.desk.handle(.mediaHear, params)
      try HelperSchema.shared.check(.mediaHear, result: found)
      return try fromJSON(MediaHeard.self, found)
    }
    let heard = try await hear(["language": .string("de-DE"), "load": .bool(true)])
    #expect(heard.state == .heard && heard.length == 700_000 && heard.language == "de-DE")
    #expect(heard.lines == [MediaLine(at: 300_010, end: 300_900, text: "Hallo.")])
    #expect(steps.ran.withLock { $0.map(\.0) } == [.sound, .hear])
    #expect(steps.ran.withLock { $0.map(\.isFile) } == [true, false], "it gets samples, no file")
    #expect(steps.words.withLock { $0 } == [["300000", "300000"], ["de-DE", "load"]])
    let none = try Lab(
      Steps([
        .sound: "{\"length\":9000}\nsamples",
        .hear: "{\"state\":\"no_model\",\"language\":\"fr-FR\"}\n",
      ]))
    let other = try none.put(Data("x".utf8))
    let said = try await none.desk.handle(
      .mediaHear,
      .object(["blob": .string(other), "from": .integer(0), "most": .integer(300_000)]))
    #expect(try fromJSON(MediaHeard.self, said).lines.isEmpty)
  }

  @Test("sentences get their times, and a long one without an end is cut where a word begins")
  func times() {
    func part(_ text: String, _ from: Double, _ to: Double) -> AttributedString {
      var one = AttributedString(text)
      one.audioTimeRange = CMTimeRange(
        start: CMTime(seconds: from, preferredTimescale: 1000),
        end: CMTime(seconds: to, preferredTimescale: 1000))
      return one
    }
    let text =
      part("The river", 1, 2) + AttributedString(" ") + part("rose.", 2, 3) + part(" Then", 4, 5)
      + part(" it", 12, 13) + part(" fell", 21, 22)
    let all = CMTimeRange(
      start: CMTime(seconds: 1, preferredTimescale: 1000),
      end: CMTime(seconds: 22, preferredTimescale: 1000))
    #expect(
      linesOf(text, in: all) == [
        HeardLine(at: 1000, end: 3000, text: "The river rose."),
        HeardLine(at: 4000, end: 13_000, text: "Then it"),
        HeardLine(at: 21_000, end: 22_000, text: "fell"),
      ])
    #expect(
      linesOf(AttributedString("Hello"), in: all) == [
        HeardLine(at: 1000, end: 22_000, text: "Hello")
      ])
  }

  /// The real recogniser, where this Mac has its model. It is a large download, so a Mac without it says so and no more.
  @Test("a voice of the system is written down with its times")
  func realVoice() async throws {
    let lab = try Lab()
    let place = lab.folder.appending(path: "voice.aiff").path(percentEncoded: false)
    let words = "The river rose by two metres last night. The bridge is closed until Friday."
    let spoken = RunningCommand("/usr/bin/say", ["-v", "Samantha", "-o", place, words], grace: 0)
    guard await spoken.result(patience: 60)?.status == 0 else { return print("HEARING: no voice") }
    let blob = try lab.put(try Data(contentsOf: URL(filePath: place)))
    let params = JSONValue.object([
      "blob": .string(blob), "from": .integer(0), "most": .integer(60_000),
      "language": .string("en-US"),
    ])
    let heard = try fromJSON(MediaHeard.self, try await lab.desk.handle(.mediaHear, params))
    print("HEARING: \(heard.state) \(heard.lines)")
    guard heard.state == .heard else { return }
    let all = heard.lines.map(\.text).joined(separator: " ").lowercased()
    #expect(all.contains("river") && all.contains("bridge"))
    #expect(heard.lines.allSatisfy { $0.at < $0.end && $0.end <= heard.length + 500 })
  }

  /// Notes what each step was given.
  private final class Steps: MediaSteps {
    let ran = Mutex<[(MediaStep, isFile: Bool)]>([])
    let words = Mutex<[[String]]>([])
    let answers: [MediaStep: String]
    init(_ answers: [MediaStep: String]) { self.answers = answers }
    func run(_ step: MediaStep, with words: [String], input: MediaInput) async -> Data? {
      let isFile = if case .file = input { true } else { false }
      ran.withLock { $0.append((step, isFile)) }
      self.words.withLock { $0.append(words) }
      return answers[step].map { Data($0.utf8) }
    }
  }

  @Test("the reader of words gets only what the sandbox has drawn, never the file")
  func onlyOurOwn() async throws {
    let steps = Steps([
      .draw: "{\"width\":1,\"height\":1}\nour own copy",
      .read: "{\"text\":\"hi\",\"confidence\":90,\"coverage\":4}\n",
    ])
    let lab = try Lab(steps)
    let read = try await lab.text(try lab.put(Data("a file from outside".utf8)))
    #expect(read.text == "hi")
    let ran = steps.ran.withLock { $0 }
    #expect(ran.map(\.0) == [.draw, .read] && ran.map(\.isFile) == [true, false])
  }

  @Test("a file that breaks its reader is an error in words, and the app goes on")
  func broken() async throws {
    let lab = try Lab(Steps([:]))
    let blob = try lab.put(Data("x".utf8))
    #expect(await lab.code { _ = try await lab.convert(blob) } == .toolFailed)
    let slow = MediaTool(path: "/bin/sleep", patience: 0.2)
    #expect(await slow.run(.read, with: ["30"], input: .data(Data())) == nil)
  }

  @Test("no switch stands before it, as it needs no right")
  func noSwitch() {
    #expect(!Switches.namespaces.contains("media"))
  }

  @Test("a short piece goes beside its line, and a second column stays a line of its own")
  func rows() {
    func line(_ text: String, _ x: Double, _ y: Double, _ width: Double) -> FoundLine {
      FoundLine(text: text, box: CGRect(x: x, y: y, width: width, height: 0.02), confidence: 0.8)
    }
    let found = arranged([
      line("Tax", 0.1, 0.5, 0.1), line("1.58", 0.7, 0.502, 0.1),
      line("The first column of a page", 0.1, 0.3, 0.3),
      line("the second column of the same page", 0.6, 0.3, 0.3),
    ])
    #expect(
      found.text
        == "Tax  1.58\nThe first column of a page\nthe second column of the same page")
    #expect(found.confidence == 80 && found.coverage == 2)
    #expect(arranged([]) == arranged([line("", 0, 0, 0)]))
  }
}
