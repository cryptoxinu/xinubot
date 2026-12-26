import AppKit
import CoreImage
import IOSurface
import ImageIO
import ScreenCaptureKit
import Virtualization

/// A locked session has no key window, and the view passes keys on only from one, though it takes clicks from any.
final class KeyWindow: NSWindow {
  override var canBecomeKey: Bool { true }
  override var canBecomeMain: Bool { true }
  override var isKeyWindow: Bool { option("--window") == "plain" ? super.isKeyWindow : true }
}

/// Way (c): the guest in a window of ours, read back through the system's capture framework, which hands a program its
/// own windows without a person's consent (`SCShareableContent.currentProcess`). Input goes to the same view as events.
@MainActor final class Screen: NSObject, SCStreamOutput, SCStreamDelegate {
  let window: NSWindow
  let view = VZVirtualMachineView()
  nonisolated static let width = Int(option("--width") ?? "1440")!
  nonisolated static let height = Int(option("--height") ?? "900")!
  private let size = NSSize(width: Screen.width, height: Screen.height)
  private var current: SCStream?
  nonisolated(unsafe) private var frames: [(at: Date, bytes: Int)] = []
  nonisolated(unsafe) private var idle = 0
  nonisolated(unsafe) private var wanted: ((Data) -> Void)?
  nonisolated(unsafe) private let context = CIContext()
  private let queue = DispatchQueue(label: "frames")

  init(_ machine: VZVirtualMachine) {
    window = KeyWindow(contentRect: NSRect(x: 0, y: 0, width: Screen.width, height: Screen.height), styleMask: [.borderless], backing: .buffered, defer: false)
    super.init()
    window.isReleasedWhenClosed = false
    view.frame = NSRect(origin: .zero, size: size)
    view.virtualMachine = machine
    view.capturesSystemKeys = true
    window.contentView = view
    // Where nobody at the host would see it: `off` the screen, `clear`, `back` behind everything, or `never` shown.
    switch option("--place") {
    case "off":
      window.setFrameOrigin(NSPoint(x: -20000, y: -20000))
      window.orderFrontRegardless()
    case "clear":
      window.alphaValue = 0
      window.ignoresMouseEvents = true
      window.orderFrontRegardless()
    case "back":
      window.level = NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.desktopWindow)) - 1)
      window.orderBack(nil)
    case "never": break
    default: window.orderFrontRegardless()
    }
    window.makeKey()
    window.makeFirstResponder(view)
  }

  private func filter() async throws -> SCContentFilter {
    let content = try await SCShareableContent.currentProcess
    guard let mine = content.windows.first(where: { $0.windowID == CGWindowID(window.windowNumber) }) else {
      throw CocoaError(.fileNoSuchFile, userInfo: [NSLocalizedDescriptionKey: "\(content.windows.count) windows, ours not among them"])
    }
    return SCContentFilter(desktopIndependentWindow: mine)
  }

  private func settings() -> SCStreamConfiguration {
    let s = SCStreamConfiguration()
    s.width = 1280
    s.height = 800
    s.minimumFrameInterval = CMTime(value: 1, timescale: 60)
    s.showsCursor = false
    s.pixelFormat = kCVPixelFormatType_32BGRA
    return s
  }

  nonisolated private func jpeg(_ image: CIImage) -> Data {
    context.jpegRepresentation(
      of: image, colorSpace: CGColorSpace(name: CGColorSpace.sRGB)!,
      options: [CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String): 0.6]) ?? Data()
  }

  func shot(_ file: URL, _ done: @escaping (String) -> Void) {
    Task { @MainActor in
      do {
        let from = Date()
        let image = try await SCScreenshotManager.captureImage(contentFilter: try await filter(), configuration: settings())
        let data = jpeg(CIImage(cgImage: image))
        try data.write(to: file)
        done(String(format: "shot of %d bytes in %.0f ms", data.count, Date().timeIntervalSince(from) * 1000))
      } catch { done("shot failed: \(error as NSError)") }
    }
  }

  /// The view drawn by our own program, with no capture framework: by AppKit and by its layer. Also names the layers.
  func layers(_ file: URL) -> String {
    var told: [String] = []
    func walk(_ layer: CALayer, _ depth: Int) {
      let holds = layer.contents.map { String(describing: type(of: $0)) } ?? "nothing"
      told.append(String(repeating: " ", count: depth) + "\(type(of: layer)) \(Int(layer.bounds.width))x\(Int(layer.bounds.height)) holds \(holds)")
      for below in layer.sublayers ?? [] { walk(below, depth + 1) }
    }
    if let layer = view.layer { walk(layer, 0) } else { told.append("no layer") }
    func colours(_ rep: NSBitmapImageRep) -> Int {
      var seen = Set<String>()
      for x in stride(from: 5, to: rep.pixelsWide, by: 40) {
        for y in stride(from: 5, to: rep.pixelsHigh, by: 40) { seen.insert(rep.colorAt(x: x, y: y)?.description ?? "none") }
      }
      return seen.count
    }
    if let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds) {
      view.cacheDisplay(in: view.bounds, to: rep)
      try? rep.representation(using: .jpeg, properties: [.compressionFactor: 0.6])?.write(to: file)
      told.append("drawn by the view: \(colours(rep)) colours")
    }
    if let layer = view.layer, let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds), let to = NSGraphicsContext(bitmapImageRep: rep) {
      layer.render(in: to.cgContext)
      told.append("drawn by the layer: \(colours(rep)) colours")
    }
    told.append("window visible \(window.isVisible) key \(window.isKeyWindow) on screen \(window.occlusionState.contains(.visible)) screens \(NSScreen.screens.count)")
    return told.joined(separator: "\n")
  }

  func stream(seconds: Double, _ done: @escaping (String) -> Void) {
    Task { @MainActor in
      do {
        let from = Date()
        try await open()
        try await Task.sleep(for: .seconds(seconds))
        try await shut()
        queue.sync {
          let first = frames.first.map { $0.at.timeIntervalSince(from) * 1000 } ?? -1
          let bytes = frames.map { $0.bytes }.sorted()
          done(
            String(
              format: "%d frames in %.0f s, %d idle, first after %.0f ms, median %d bytes", frames.count, seconds, idle, first, bytes.isEmpty ? 0 : bytes[bytes.count / 2]
            ))
        }
      } catch { done("stream failed: \(error as NSError)") }
    }
  }

  /// Presses a key ten times and waits for the picture that follows each. The guest shows a text field in front.
  func delay(_ done: @escaping (String) -> Void) {
    Task { @MainActor in
      do {
        try await open()
        var times: [Double] = []
        for _ in 0..<20 {
          try await Task.sleep(for: .milliseconds(700))
          let from = Date()
          queue.sync { wanted = nil }
          let arrived = await withCheckedContinuation { (go: CheckedContinuation<Date?, Never>) in
            var used = false
            queue.sync {
              wanted = { _ in
                if !used {
                  used = true
                  go.resume(returning: Date())
                }
              }
            }
            enter("x")
            queue.asyncAfter(deadline: .now() + 2) {
              if !used {
                used = true
                go.resume(returning: nil)
              }
            }
          }
          if let arrived { times.append(arrived.timeIntervalSince(from) * 1000) }
        }
        try await shut()
        times.sort()
        done(times.isEmpty ? "no picture followed" : String(format: "%d of 20, median %.0f ms, worst %.0f ms", times.count, times[times.count / 2], times.last!))
      } catch { done("delay failed: \(error as NSError)") }
    }
  }

  private func open() async throws {
    queue.sync {
      frames = []
      idle = 0
    }
    let s = SCStream(filter: try await filter(), configuration: settings(), delegate: self)
    try s.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
    try await s.startCapture()
    current = s
  }
  private func shut() async throws {
    try await current?.stopCapture()
    current = nil
  }

  nonisolated func stream(_ stream: SCStream, didStopWithError error: Error) { say("stream stopped: \(error as NSError)") }
  nonisolated func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
    let notes = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]]
    let status = (notes?.first?[.status] as? Int).flatMap(SCFrameStatus.init(rawValue:))
    guard status == .complete, let pixels = sample.imageBuffer else {
      idle += 1
      return
    }
    let data = jpeg(CIImage(cvPixelBuffer: pixels))
    frames.append((Date(), data.count))
    if let w = wanted {
      wanted = nil
      w(data)
    }
  }

  // MARK: the picture drawn by our own program

  /// The view into a bitmap, by AppKit. Nothing leaves the process, so no permission is asked.
  private func draw(_ rep: NSBitmapImageRep) { view.cacheDisplay(in: view.bounds, to: rep) }

  /// A cheap sign that the picture may have changed: the surface the view shows and how often it was written.
  private func mark() -> UInt64? { surface().map { UInt64(IOSurfaceGetID($0)) << 32 | UInt64(IOSurfaceGetSeed($0)) } }

  private func surface() -> IOSurfaceRef? {
    func find(_ layer: CALayer) -> IOSurfaceRef? {
      if let held = layer.contents, CFGetTypeID(held as CFTypeRef) == IOSurfaceGetTypeID() {
        return (held as! IOSurfaceRef)
      }
      for below in layer.sublayers ?? [] { if let found = find(below) { return found } }
      return nil
    }
    return view.layer.flatMap(find)
  }

  private func processor() -> Double {
    var used = rusage()
    getrusage(RUSAGE_SELF, &used)
    return Double(used.ru_utime.tv_sec + used.ru_stime.tv_sec) + Double(used.ru_utime.tv_usec + used.ru_stime.tv_usec) / 1e6
  }

  /// Looks 60 times a second, draws and packs a picture when the mark moved, and says what that cost.
  /// With `direct` it reads the view's surface itself and does not ask AppKit to draw.
  func own(seconds: Double, edge: Int, direct: Bool, _ done: @escaping (String) -> Void) {
    Task { @MainActor in
      guard let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { return done("no bitmap") }
      let scale = min(1, Double(edge) / Double(max(rep.pixelsWide, rep.pixelsHigh)))
      let from = Date()
      let cost = processor()
      var last: UInt64?
      var looks = 0
      var moved = 0
      var whole = 0
      var drawing: [Double] = []
      var packing: [Double] = []
      var sizes: [Int] = []
      var hash = 0
      while Date().timeIntervalSince(from) < seconds {
        looks += 1
        let now = mark()
        if now == nil || now != last {
          last = now
          moved += 1
          let a = Date()
          let held = direct ? surface() : nil
          if held == nil { draw(rep) }
          let b = Date()
          let image = (held.map { CIImage(ioSurface: $0) } ?? CIImage(cgImage: rep.cgImage!)).transformed(by: CGAffineTransform(scaleX: scale, y: scale))
          let data = jpeg(image)
          drawing.append(b.timeIntervalSince(a) * 1000)
          packing.append(Date().timeIntervalSince(b) * 1000)
          sizes.append(data.count)
          if data.hashValue != hash {
            whole += 1
            hash = data.hashValue
          }
        }
        try? await Task.sleep(for: .milliseconds(12))
      }
      let took = Date().timeIntervalSince(from)
      func middle(_ x: [Double]) -> Double { x.isEmpty ? 0 : x.sorted()[x.count / 2] }
      done(
        String(
          format: "%d looks, %d marks, %d different pictures in %.1f s (%.1f a second), drawing %.1f ms, packing %.1f ms, %.0f bytes, %.0f %% of a core, mark %@",
          looks, moved, whole, took, Double(whole) / took, middle(drawing), middle(packing), middle(sizes.map(Double.init)),
          (processor() - cost) / took * 100, last == nil ? "missing" : "found"))
    }
  }

  /// Presses a key 30 times and waits each time until the drawn picture differs; from the key to the packed picture.
  func ownDelay(_ done: @escaping (String) -> Void) {
    Task { @MainActor in
      guard let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds), let bytes = rep.bitmapData else { return done("no bitmap") }
      let size = rep.bytesPerRow * rep.pixelsHigh
      let old = UnsafeMutablePointer<UInt8>.allocate(capacity: size)
      defer { old.deallocate() }
      var times: [Double] = []
      for _ in 0..<30 {
        try? await Task.sleep(for: .milliseconds(400))
        draw(rep)
        memcpy(old, bytes, size)
        let from = Date()
        enter("x")
        while Date().timeIntervalSince(from) < 2 {
          try? await Task.sleep(for: .milliseconds(8))
          draw(rep)
          if memcmp(old, bytes, size) != 0 {
            _ = jpeg(CIImage(cgImage: rep.cgImage!))
            times.append(Date().timeIntervalSince(from) * 1000)
            break
          }
        }
      }
      times.sort()
      done(
        times.isEmpty
          ? "no picture followed"
          : String(
            format: "%d of 30, median %.0f ms, 95th percentile %.0f ms, worst %.0f ms", times.count, times[times.count / 2], times[times.count * 95 / 100], times.last!))
    }
  }

  // MARK: input

  private static let codes: [Character: UInt16] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14,
    "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26, "-": 27,
    "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35, "l": 37, "j": 38, "'": 39, "k": 40, ";": 41,
    "\\": 42, ",": 43, "/": 44, "n": 45, "m": 46, ".": 47, " ": 49, "`": 50,
  ]
  private static let shifted: [Character: Character] = [
    "!": "1", "@": "2", "#": "3", "$": "4", "%": "5", "^": "6", "&": "7", "*": "8", "(": "9", ")": "0", "_": "-", "+": "=",
    "{": "[", "}": "]", "|": "\\", ":": ";", "\"": "'", "<": ",", ">": ".", "?": "/", "~": "`",
  ]
  private static let named: [String: UInt16] = [
    "return": 36, "tab": 48, "space": 49, "delete": 51, "escape": 53, "left": 123, "right": 124, "down": 125, "up": 126,
  ]

  func enter(_ text: String) {
    for c in text {
      let plain = Self.shifted[c] ?? Character(c.lowercased())
      guard let code = Self.codes[plain] else { continue }
      press(code, String(c), c != plain ? .shift : [])
    }
  }

  func key(_ name: String, _ modifiers: ArraySlice<String>) {
    var flags: NSEvent.ModifierFlags = []
    if modifiers.contains("command") { flags.insert(.command) }
    if modifiers.contains("control") { flags.insert(.control) }
    if modifiers.contains("option") { flags.insert(.option) }
    if modifiers.contains("shift") { flags.insert(.shift) }
    if let code = Self.named[name] ?? Self.codes[Character(name)] { press(code, name.count == 1 ? name : "", flags) }
  }

  /// Each with its key and the bit that names the left one of the two (IOLLEvent.h): the view takes a modifier only with it.
  private static let holds: [(NSEvent.ModifierFlags, UInt16, UInt)] = [
    (.command, 55, 0x08), (.shift, 56, 0x02), (.option, 58, 0x20), (.control, 59, 0x01),
  ]

  /// `--keys window` sends them through the window, as the system would, and not straight to the view.
  private func send(_ kind: NSEvent.EventType, _ code: UInt16, _ text: String, _ flags: NSEvent.ModifierFlags) {
    guard let e = event(kind, code, text, flags) else { return }
    if option("--keys") == "window" { return window.sendEvent(e) }
    switch kind {
    case .keyDown: view.keyDown(with: e)
    case .keyUp: view.keyUp(with: e)
    default: view.flagsChanged(with: e)
    }
  }

  private func press(_ code: UInt16, _ text: String, _ flags: NSEvent.ModifierFlags) {
    var held: NSEvent.ModifierFlags = []
    for (flag, key, left) in Self.holds where flags.contains(flag) {
      held.formUnion([flag, NSEvent.ModifierFlags(rawValue: left)])
      send(.flagsChanged, key, "", held)
    }
    send(.keyDown, code, text, held)
    send(.keyUp, code, text, held)
    for (flag, key, left) in Self.holds.reversed() where flags.contains(flag) {
      held.subtract([flag, NSEvent.ModifierFlags(rawValue: left)])
      send(.flagsChanged, key, "", held)
    }
  }

  private func event(_ kind: NSEvent.EventType, _ code: UInt16, _ text: String, _ flags: NSEvent.ModifierFlags) -> NSEvent? {
    NSEvent.keyEvent(
      with: kind, location: .zero, modifierFlags: flags, timestamp: ProcessInfo.processInfo.systemUptime,
      windowNumber: window.windowNumber, context: nil, characters: text, charactersIgnoringModifiers: text, isARepeat: false, keyCode: code)
  }

  /// Points of the guest's screen, from its top left corner.
  func click(_ x: Double, _ y: Double) {
    let at = NSPoint(x: x, y: size.height - y)
    func mouse(_ kind: NSEvent.EventType) -> NSEvent? {
      NSEvent.mouseEvent(
        with: kind, location: at, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
        windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: kind == .leftMouseDown ? 1 : 0)
    }
    if let e = mouse(.mouseMoved) { view.mouseMoved(with: e) }
    if let e = mouse(.leftMouseDown) { view.mouseDown(with: e) }
    if let e = mouse(.leftMouseUp) { view.mouseUp(with: e) }
  }
}
