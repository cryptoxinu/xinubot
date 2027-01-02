import AppKit
import IOSurface
import ImageIO
import MacCore
import UniformTypeIdentifiers
import Virtualization

/// The view passes keys on only from the key window, and one that nobody sees never becomes that by itself.
private final class HiddenWindow: NSWindow {
  override var canBecomeKey: Bool { true }
  override var canBecomeMain: Bool { false }
  override var isKeyWindow: Bool { true }
  /// The system would bring it back onto a screen.
  override func constrainFrameRect(_ frame: NSRect, to screen: NSScreen?) -> NSRect { frame }
}

/// Apple's view of the guest in a window that lies beside every screen of this Mac (E11, question 6). Our own program draws that view into
/// a picture, so nothing asks for a permission, and it is right while this Mac is locked too.
@MainActor final class HiddenScreen: GuestScreen {
  private static let away = NSPoint(x: -20_000, y: -20_000)
  private static let furthest: Double = 2_000
  private let window: NSWindow
  private let view: VZVirtualMachineView

  init(_ view: VZVirtualMachineView) {
    self.view = view
    // The making of a guest shows a window in the Dock. This one never does.
    NSApplication.shared.setActivationPolicy(.accessory)
    let size = NSSize(width: GuestConfiguration.width, height: GuestConfiguration.height)
    window = HiddenWindow(
      contentRect: NSRect(origin: Self.away, size: size), styleMask: [.borderless],
      backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.isExcludedFromWindowsMenu = true
    window.ignoresMouseEvents = true
    window.hasShadow = false
    window.animationBehavior = .none
    window.collectionBehavior = [.stationary, .ignoresCycle, .fullScreenNone]
    // With it the view would take the system's own shortcuts from whoever sits at this Mac. What is for the guest is passed to
    // the view by itself below, Command and Tab too.
    view.capturesSystemKeys = false
    view.frame = NSRect(origin: .zero, size: size)
    window.contentView = view
    window.orderFrontRegardless()
    window.makeFirstResponder(view)
  }

  func close() {
    window.orderOut(nil)
    view.virtualMachine = nil
    window.contentView = nil
    window.close()
  }

  // MARK: The picture

  /// The surface that the view shows, and how often it was written.
  var mark: UInt64? {
    view.layer.flatMap { Self.surface(of: $0) }.map {
      UInt64(IOSurfaceGetID($0)) << 32 | UInt64(IOSurfaceGetSeed($0))
    }
  }

  private static func surface(of layer: CALayer) -> IOSurfaceRef? {
    if let held = layer.contents, CFGetTypeID(held as CFTypeRef) == IOSurfaceGetTypeID() {
      return (held as! IOSurfaceRef)
    }
    for below in layer.sublayers ?? [] {
      if let found = surface(of: below) { return found }
    }
    return nil
  }

  func draw() -> CGImage? {
    guard let picture = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { return nil }
    view.cacheDisplay(in: view.bounds, to: picture)
    return picture.cgImage
  }

  // MARK: The hands

  func take(_ step: ScreenStep) {
    switch step {
    case .move(let at, let button):
      switch button {
      case nil: pass(mouse(.mouseMoved, at))
      case .left: pass(mouse(.leftMouseDragged, at))
      case .right: pass(mouse(.rightMouseDragged, at))
      }
    case .button(.left, let isDown, let at): pass(mouse(isDown ? .leftMouseDown : .leftMouseUp, at))
    case .button(.right, let isDown, let at):
      pass(mouse(isDown ? .rightMouseDown : .rightMouseUp, at))
    case .wheel(let dx, let dy): pass(wheel(dx, dy))
    case .key(let code, let isDown, let text, let with):
      pass(key(isDown ? .keyDown : .keyUp, code, text, with))
    case .modifier(let code, let with): pass(key(.flagsChanged, code, "", with))
    }
  }

  /// Straight to the view, as this window is never the one that the system has in front.
  private func pass(_ event: NSEvent?) {
    guard let event else { return }
    switch event.type {
    case .mouseMoved: view.mouseMoved(with: event)
    case .leftMouseDown: view.mouseDown(with: event)
    case .leftMouseDragged: view.mouseDragged(with: event)
    case .leftMouseUp: view.mouseUp(with: event)
    case .rightMouseDown: view.rightMouseDown(with: event)
    case .rightMouseDragged: view.rightMouseDragged(with: event)
    case .rightMouseUp: view.rightMouseUp(with: event)
    case .scrollWheel: view.scrollWheel(with: event)
    case .keyDown: view.keyDown(with: event)
    case .keyUp: view.keyUp(with: event)
    case .flagsChanged: view.flagsChanged(with: event)
    default: return
    }
  }

  /// The view counts from the bottom.
  private func mouse(_ kind: NSEvent.EventType, _ at: ScreenPoint) -> NSEvent? {
    let isDown = kind == .leftMouseDown || kind == .rightMouseDown
    return NSEvent.mouseEvent(
      with: kind, location: NSPoint(x: at.x, y: Double(GuestConfiguration.height) - at.y),
      modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
      windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 1,
      pressure: isDown ? 1 : 0)
  }

  /// A wheel of the system counts the other way round.
  private func wheel(_ dx: Double, _ dy: Double) -> NSEvent? {
    let (across, down) = (Self.wheel(-dx), Self.wheel(-dy))
    let event = CGEvent(
      scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: down, wheel2: across,
      wheel3: 0)
    return event.flatMap { NSEvent(cgEvent: $0) }
  }
  private static func wheel(_ way: Double) -> Int32 {
    Int32(min(max(way, -furthest), furthest).rounded())
  }

  /// The view takes a modifier only with the bit that names the left one of the two keys (IOLLEvent.h).
  private static let flags: [(Modifiers, NSEvent.ModifierFlags, UInt)] = [
    (.shift, .shift, 0x02), (.control, .control, 0x01), (.option, .option, 0x20),
    (.command, .command, 0x08),
  ]

  private func key(
    _ kind: NSEvent.EventType, _ code: UInt16, _ text: String, _ with: Modifiers
  ) -> NSEvent? {
    var flags: NSEvent.ModifierFlags = []
    for (one, flag, left) in Self.flags where with.contains(one) {
      flags.formUnion([flag, NSEvent.ModifierFlags(rawValue: left)])
    }
    return NSEvent.keyEvent(
      with: kind, location: .zero, modifierFlags: flags,
      timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
      context: nil, characters: text, charactersIgnoringModifiers: text, isARepeat: false,
      keyCode: code)
  }
}

enum Jpeg {
  /// Never larger than it was drawn.
  static func pack(_ image: CGImage, longest edge: Int, quality: Double) -> Data? {
    let scale = min(1, Double(edge) / Double(max(image.width, image.height, 1)))
    let size = (
      width: max(1, Int((Double(image.width) * scale).rounded())),
      height: max(1, Int((Double(image.height) * scale).rounded()))
    )
    guard let space = CGColorSpace(name: CGColorSpace.sRGB),
      let context = CGContext(
        data: nil, width: size.width, height: size.height, bitsPerComponent: 8, bytesPerRow: 0,
        space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
    else { return nil }
    context.interpolationQuality = .medium
    context.draw(image, in: CGRect(x: 0, y: 0, width: size.width, height: size.height))
    let data = NSMutableData()
    guard let small = context.makeImage(),
      let target = CGImageDestinationCreateWithData(
        data, UTType.jpeg.identifier as CFString, 1, nil)
    else { return nil }
    CGImageDestinationAddImage(
      target, small, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
    return CGImageDestinationFinalize(target) ? data as Data : nil
  }
}
