import AppKit
import MacCore
import Virtualization

/// The guest in a window at this Mac, for the one step that is the owner's: to install our helper from the read-only disk
/// (L60, rule 6). It closes by itself when that is done.
@MainActor final class SetUpWindow: NSObject, NSWindowDelegate {
  private static let bar: CGFloat = 64
  private let window: NSWindow
  private let screen: VZVirtualMachineView
  private let password: String
  private let closed: @MainActor () -> Void

  init(screen: VZVirtualMachineView, password: String, closed: @escaping @MainActor () -> Void) {
    self.screen = screen
    self.password = password
    self.closed = closed
    window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 1152, height: 720 + Self.bar),
      styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered,
      defer: false)
    super.init()
    window.title = "The bot’s Mac"
    window.isReleasedWhenClosed = false
    window.delegate = self
    window.contentMinSize = NSSize(width: 800, height: 500 + Self.bar)
    window.contentView = content()
    window.center()
    let app = NSApplication.shared
    app.setActivationPolicy(.regular)
    app.activate()
    window.makeKeyAndOrderFront(nil)
    window.makeFirstResponder(screen)
  }

  func close() {
    window.delegate = nil
    window.orderOut(nil)
    screen.virtualMachine = nil
  }

  private func content() -> NSView {
    let words = NSTextField(
      wrappingLabelWithString:
        "Wait until the desktop stands. Then open the disk “\(HelperKit.volume)” in the Finder and double-click "
        + "“\(HelperKit.installer)”. When it asks for a password, click the button. This window closes by itself."
    )
    words.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    let button = NSButton(
      title: "Type the Password", target: self, action: #selector(typePassword))
    button.setContentHuggingPriority(.required, for: .horizontal)
    // The keys belong to the guest, also after a click on it.
    button.refusesFirstResponder = true
    let bar = NSStackView(views: [words, button])
    bar.spacing = 16
    bar.edgeInsets = NSEdgeInsets(top: 8, left: 16, bottom: 8, right: 16)
    let all = NSView()
    for view in [bar, screen] as [NSView] {
      view.translatesAutoresizingMaskIntoConstraints = false
      all.addSubview(view)
    }
    NSLayoutConstraint.activate([
      bar.topAnchor.constraint(equalTo: all.topAnchor),
      bar.leadingAnchor.constraint(equalTo: all.leadingAnchor),
      bar.trailingAnchor.constraint(equalTo: all.trailingAnchor),
      bar.heightAnchor.constraint(greaterThanOrEqualToConstant: Self.bar),
      screen.topAnchor.constraint(equalTo: bar.bottomAnchor),
      screen.leadingAnchor.constraint(equalTo: all.leadingAnchor),
      screen.trailingAnchor.constraint(equalTo: all.trailingAnchor),
      screen.bottomAnchor.constraint(equalTo: all.bottomAnchor),
    ])
    return all
  }

  @objc private func typePassword() {
    window.makeFirstResponder(screen)
    for key in Typing.keys(for: password) {
      for kind in [NSEvent.EventType.keyDown, .keyUp] {
        guard
          let event = NSEvent.keyEvent(
            with: kind, location: .zero, modifierFlags: [],
            timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
            context: nil, characters: key.text, charactersIgnoringModifiers: key.text,
            isARepeat: false, keyCode: key.code)
        else { continue }
        if kind == .keyDown { screen.keyDown(with: event) } else { screen.keyUp(with: event) }
      }
    }
  }

  func windowShouldClose(_ sender: NSWindow) -> Bool {
    let ask = NSAlert()
    ask.messageText = "Stop making the bot’s Mac?"
    ask.informativeText = "What was made so far is deleted. You can start again at any time."
    ask.addButton(withTitle: "Go On")
    ask.addButton(withTitle: "Stop and Delete")
    ask.buttons[1].hasDestructiveAction = true
    ask.beginSheetModal(for: window) { [weak self] answer in
      if answer == .alertSecondButtonReturn { self?.closed() }
    }
    return false
  }
}

/// The keys of the letters that a guest's password is made of, and Return at the end.
enum Typing {
  static let codes: [Character: UInt16] = [
    "b": 11, "c": 8, "d": 2, "e": 14, "f": 3, "g": 5, "h": 4, "i": 34, "j": 38, "k": 40, "l": 37,
    "n": 45, "o": 31, "p": 35, "r": 15, "s": 1, "t": 17, "u": 32, "v": 9, "x": 7,
  ]

  static func keys(for password: String) -> [(code: UInt16, text: String)] {
    password.compactMap { letter in codes[letter].map { ($0, String(letter)) } } + [(36, "\r")]
  }
}
