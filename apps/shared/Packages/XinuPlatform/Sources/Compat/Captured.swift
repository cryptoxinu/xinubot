import SwiftUI

extension View {
  /// Says whether the screen of the device is recorded or mirrored. A Mac cannot say it: there the window itself is left
  /// out of every picture and every recording instead, unless the owner lets it in.
  @ViewBuilder public func watchesCapture(
    isLetIn: Bool, _ tell: @escaping (Bool) -> Void
  ) -> some View {
    #if os(iOS)
      modifier(CaptureWatch(tell: tell))
    #else
      background(KeptOut(isLetIn: isLetIn).accessibilityHidden(true))
    #endif
  }
}

#if os(iOS)
  private struct CaptureWatch: ViewModifier {
    let tell: (Bool) -> Void
    @Environment(\.isSceneCaptured) private var isCaptured

    func body(content: Content) -> some View {
      content.onChange(of: isCaptured, initial: true) { tell(isCaptured) }
    }
  }
#else
  import AppKit

  private struct KeptOut: NSViewRepresentable {
    let isLetIn: Bool

    final class Anchor: NSView {
      var isLetIn = false { didSet { update() } }
      private weak var kept: NSWindow?

      override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if kept !== window { kept?.sharingType = .readOnly }
        kept = window
        update()
      }

      func update() { window?.sharingType = isLetIn ? .readOnly : .none }
      func end() { kept?.sharingType = .readOnly }
    }

    func makeNSView(context: Context) -> Anchor { Anchor() }
    func updateNSView(_ view: Anchor, context: Context) { view.isLetIn = isLetIn }
    static func dismantleNSView(_ view: Anchor, coordinator: ()) { view.end() }
  }
#endif
