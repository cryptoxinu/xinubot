#if os(macOS)
  import AppKit
  import SwiftUI

  /// A window that nobody sees, with a view in it that can be read and clicked.
  @MainActor final class Seen {
    let window: NSWindow
    let host: NSView
    let width: CGFloat

    /// `isRead`: whether something like VoiceOver asks for the parts.
    init(_ view: some View, width: CGFloat, isRead: Bool = true) {
      self.width = width
      host = NSHostingView(rootView: view.frame(width: width))
      window = NSWindow(
        contentRect: NSRect(x: -9000, y: -9000, width: width, height: 900),
        styleMask: [.borderless], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      window.alphaValue = 0
      window.contentView = host
      window.orderFrontRegardless()
      host.layoutSubtreeIfNeeded()
      guard isRead else { return }
      // SwiftUI makes its tree for assistive technology only where one asks for it.
      let set = Selector(("accessibilitySetValue:forAttribute:"))
      NSApplication.shared.perform(set, with: true as NSNumber, with: "AXEnhancedUserInterface")
      RunLoop.main.run(until: .now.addingTimeInterval(0.2))
    }

    deinit { MainActor.assumeIsolated { window.close() } }

    struct Part {
      let role: String
      let words: String
      let actions: [String]
      /// In the window.
      let frame: CGRect
    }

    /// What the system reads, in its order.
    var parts: [Part] {
      var found: [Part] = []
      func walk(_ element: AnyObject) {
        func get(_ name: String) -> Any? {
          let read = Selector((name))
          return element.responds(to: read)
            ? element.perform(read)?.takeUnretainedValue() : nil
        }
        func text(_ name: String) -> String? {
          let value = get(name)
          let words = value as? String ?? (value as? NSAttributedString)?.string
          return words?.isEmpty == false ? words : nil
        }
        // A Mac menu button can give its name as a title instead of a label.
        let words = [
          text("accessibilityLabel") ?? text("accessibilityTitle"),
          text("accessibilityValue"), text("accessibilityValueDescription"),
        ].compactMap(\.self).joined(separator: " | ")
        let actions = get("accessibilityCustomActions") as? [NSAccessibilityCustomAction] ?? []
        if !words.isEmpty || !actions.isEmpty {
          let place = (element as? NSObject)?.value(forKey: "accessibilityFrame") as? NSValue
          found.append(
            Part(
              role: get("accessibilityRole") as? String ?? "", words: words,
              actions: actions.map(\.name),
              frame: window.convertFromScreen(place?.rectValue ?? .zero)))
        }
        for child in get("accessibilityChildren") as? [AnyObject] ?? [] { walk(child) }
      }
      walk(host)
      return found
    }

    func click(_ place: CGPoint) {
      for kind in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
        guard
          let event = NSEvent.mouseEvent(
            with: kind, location: place, modifierFlags: [],
            timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
            context: nil, eventNumber: 1, clickCount: 1, pressure: 1)
        else { continue }
        window.sendEvent(event)
        RunLoop.main.run(until: .now.addingTimeInterval(0.05))
      }
    }
  }
#endif
