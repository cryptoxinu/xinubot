#if DEBUG
  import ImageIO
  import SwiftUI
  import UniformTypeIdentifiers
  import XinuCompat

  /// Compares a view with the picture of it that lies beside the tests, one for each platform and mode. Movement is off
  /// and glass is solid, because neither can be drawn twice alike. `XINU_RECORD_LOOK=1` (for `xcodebuild` with the
  /// prefix `TEST_RUNNER_`) takes the pictures anew; look at them before you commit them. `XINU_PICTURES=<folder>` leaves
  /// the result as it is and also lays there what has no picture yet or differs from it, so the run that tests shows it
  /// too; with `XINU_PICTURES_ALL=1` all of them.
  @MainActor
  public enum LookPicture {
    /// How far one part of a pixel may lie from the picture, of 255, after its neighbours were mixed in.
    private static let distance = 28
    /// How many of a thousand pixels may lie further. Letters differ a little from one system to the next.
    private static let share = 12

    /// Where the pictures of a run are laid for somebody to look at.
    struct Shelf {
      let folder: URL
      var takesAll = false

      static var asked: Shelf? {
        let environment = ProcessInfo.processInfo.environment
        guard let folder = environment["XINU_PICTURES"], !folder.isEmpty else { return nil }
        return Shelf(
          folder: URL(filePath: folder), takesAll: environment["XINU_PICTURES_ALL"] == "1")
      }
    }

    /// Says what differs. Empty when all is well. A view that `hasField` is drawn in a window, for without one the
    /// system puts a bar in the place of a field for text, and a sign for "no entry" in that of a
    /// `Picker`. So is one that `hasMenu` on the phone, which leaves the words of a menu out and
    /// has that sign for a switch too.
    public static func check(
      _ view: some View, _ name: String, width: CGFloat? = 393, size: DynamicTypeSize = .large,
      hasField: Bool = false, hasMenu: Bool = false, beside file: String = #filePath
    ) -> [String] {
      let isInWindow = hasField || (hasMenu && Size.target == Size.touch)
      return check(
        view, name, width: width, size: size, isInWindow: isInWindow, beside: file,
        shelf: Shelf.asked)
    }

    static func check(
      _ view: some View, _ name: String, width: CGFloat?, size: DynamicTypeSize,
      isInWindow: Bool = false, beside file: String, shelf: Shelf?
    ) -> [String] {
      [ColorScheme.light, .dark].compactMap { scheme in
        compare(
          draw(view, width, size, scheme, isInWindow), Reference(name, scheme, beside: file), shelf)
      }
    }

    /// A whole page of the app in a window of this size, drawn once all that the page reads has come. Until
    /// `isThere` it is not looked at. A page that keeps something from one drawing to the next is made anew for each of
    /// the `schemes`.
    public static func checkPage(
      _ page: some View, _ name: String, window: CGSize, size: DynamicTypeSize = .large,
      schemes: [ColorScheme] = [.light, .dark], beside file: String = #filePath,
      once isThere: () -> Bool = { true }
    ) async -> [String] {
      var problems: [String] = []
      for scheme in schemes {
        let whole = still(page.frame(width: window.width, height: window.height), size, scheme)
        let image = await WindowPicture.settled(whole, scheme, once: isThere)
        if let problem = compare(image, Reference(name, scheme, beside: file), Shelf.asked) {
          problems.append(problem)
        }
      }
      return problems
    }

    /// The picture that one is held against.
    private struct Reference {
      let name: String
      let place: URL

      init(_ name: String, _ scheme: ColorScheme, beside file: String) {
        self.name = name
        place = URL(filePath: file).deletingLastPathComponent().appending(path: "Pictures")
          .appending(path: Size.target == Size.touch ? "phone" : "mac")
          .appending(path: "\(name)-\(scheme == .dark ? "dark" : "light").png")
      }
    }

    private static func compare(
      _ image: CGImage?, _ reference: Reference, _ shelf: Shelf?
    ) -> String? {
      let (name, place) = (reference.name, reference.place)
      guard let image, let drawn = Pixels(image) else { return "\(name): no picture" }
      if ProcessInfo.processInfo.environment["XINU_RECORD_LOOK"] == "1" {
        return save(image, to: place) ? nil : "\(name): could not be saved"
      }
      guard let source = CGImageSourceCreateWithURL(place as CFURL, nil),
        let kept = CGImageSourceCreateImageAtIndex(source, 0, nil).flatMap(Pixels.init)
      else {
        lay(image, of: place, as: "missing", on: shelf)
        return "\(name): \(place.lastPathComponent) is missing"
      }
      let difference = drawn.difference(from: kept, distance: distance, share: share)
      if difference != nil || shelf?.takesAll == true {
        lay(image, of: place, as: difference == nil ? "alike" : "differs", on: shelf)
      }
      return difference.map { "\(place.lastPathComponent): \($0)" }
    }

    /// Below the state stands the whole path of the reference; `tools/src/pictures.ts` reads both.
    private static func lay(_ image: CGImage, of place: URL, as state: String, on shelf: Shelf?) {
      guard let shelf else { return }
      let copy = shelf.folder.appending(path: state).appending(path: String(place.path.dropFirst()))
      if !save(image, to: copy) { print("\(copy.path) could not be written") }
    }

    private static func draw(
      _ view: some View, _ width: CGFloat?, _ size: DynamicTypeSize, _ scheme: ColorScheme,
      _ isInWindow: Bool
    ) -> CGImage? {
      let page = still(
        view.frame(width: width).fixedSize(horizontal: false, vertical: true), size, scheme)
      if isInWindow { return WindowPicture.take(page, scheme) }
      let renderer = ImageRenderer(content: page)
      renderer.scale = 1
      return renderer.whole
    }

    /// Nothing in it moves, and it says its times and words the same everywhere.
    private static func still(
      _ view: some View, _ size: DynamicTypeSize, _ scheme: ColorScheme
    ) -> some View {
      view.background(Tint.canvas)
        .environment(\.avatarsHoldStill, true).environment(\.glassIsSolid, true)
        .environment(\.secretsAreDrawn, true)
        .environment(\.colorScheme, scheme).environment(\.locale, Locale(identifier: "en_GB"))
        .environment(\.timeZone, .gmt).dynamicTypeSize(size)
    }

    private static func save(_ image: CGImage, to place: URL) -> Bool {
      let data = NSMutableData()
      guard
        let file = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil)
      else { return false }
      CGImageDestinationAddImage(file, image, nil)
      guard CGImageDestinationFinalize(file) else { return false }
      do {
        try FileManager.default.createDirectory(
          at: place.deletingLastPathComponent(), withIntermediateDirectories: true)
        try bare(data as Data).write(to: place)
        return true
      } catch { return false }
    }

    /// Only the picture itself: the system writes a note about it into every file, and `check:leaks` takes no notes.
    private static func bare(_ png: Data) -> Data {
      let kept: Set<String> = ["IHDR", "sRGB", "PLTE", "tRNS", "IDAT", "IEND"]
      var result = png.prefix(8)
      var place = png.startIndex + 8
      while place + 12 <= png.endIndex {
        let length = png[place..<place + 4].reduce(0) { $0 << 8 | Int($1) }
        let end = min(place + 12 + length, png.endIndex)
        if let kind = String(bytes: png[place + 4..<place + 8], encoding: .ascii),
          kept.contains(kind)
        {
          result += png[place..<end]
        }
        place = end
      }
      return result
    }
  }

  /// The three parts of light of every pixel, one after the other.
  private struct Pixels {
    let width: Int
    let height: Int
    private var bytes: [UInt8]

    init?(_ image: CGImage) {
      (width, height) = (image.width, image.height)
      bytes = [UInt8](repeating: 0, count: width * height * 4)
      let (width, height) = (width, height)
      let isDrawn = bytes.withUnsafeMutableBytes { buffer in
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
          let context = CGContext(
            data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8,
            bytesPerRow: width * 4, space: space,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        else { return false }
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        return true
      }
      if !isDrawn { return nil }
    }

    func difference(from kept: Pixels, distance: Int, share: Int) -> String? {
      guard abs(width - kept.width) <= 1, abs(height - kept.height) <= 2 else {
        return "\(width) by \(height), was \(kept.width) by \(kept.height)"
      }
      let (across, down) = (min(width, kept.width) - 2, min(height, kept.height) - 2)
      guard across > 0, down > 0 else { return "too small to compare" }
      var far = 0
      bytes.withUnsafeBufferPointer { mine in
        kept.bytes.withUnsafeBufferPointer { theirs in
          for y in 1...down {
            for x in 1...across
            where Self.differs(mine, width, theirs, kept.width, x, y, distance) { far += 1 }
          }
        }
      }
      return far * 1000 > across * down * share ? "\(far) of \(across * down) pixels differ" : nil
    }

    /// The nine pixels around a place together, so that a letter may sit half a point beside its old place.
    private static func differs(
      _ mine: UnsafeBufferPointer<UInt8>, _ width: Int, _ theirs: UnsafeBufferPointer<UInt8>,
      _ keptWidth: Int, _ x: Int, _ y: Int, _ distance: Int
    ) -> Bool {
      for part in 0..<3 {
        var sum = 0
        for row in (y - 1)...(y + 1) {
          for column in (x - 1)...(x + 1) {
            sum += Int(mine[(row * width + column) * 4 + part])
            sum -= Int(theirs[(row * keptWidth + column) * 4 + part])
          }
        }
        if abs(sum) > distance * 9 { return true }
      }
      return false
    }
  }
#endif
