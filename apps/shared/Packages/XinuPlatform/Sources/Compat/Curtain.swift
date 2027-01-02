import SwiftUI

extension View {
  /// Hides everything of the app while `isDown`, sheets and full-screen views included.
  @ViewBuilder public func curtain<Content: View>(
    isDown: Bool, @ViewBuilder content: @escaping () -> Content
  ) -> some View {
    #if os(iOS)
      background(CurtainWindow(isDown: isDown, content: content))
    #else
      // A Mac shows sheets inside their window, and lane L35a hides the window itself.
      overlay { if isDown { content() } }
    #endif
  }
}

#if os(iOS)
  import UIKit

  /// A window above all others. An overlay in the view tree would lie under a sheet.
  private struct CurtainWindow<Content: View>: UIViewRepresentable {
    let isDown: Bool
    @ViewBuilder let content: () -> Content

    final class Anchor: UIView {
      var curtain: UIWindow?
      var isDown = false
      var makeContent: (() -> UIViewController)?

      override func didMoveToWindow() {
        super.didMoveToWindow()
        update()
      }

      func update() {
        guard isDown, let scene = window?.windowScene, let makeContent else {
          if !isDown {
            curtain?.isHidden = true
            curtain = nil
          }
          return
        }
        guard curtain == nil else { return }
        let window = UIWindow(windowScene: scene)
        window.windowLevel = .alert + 1
        window.rootViewController = makeContent()
        window.accessibilityViewIsModal = true
        // It is never the key window, so the keyboard and the entry behind it stay as they are.
        window.isHidden = false
        curtain = window
      }
    }

    func makeUIView(context: Context) -> Anchor {
      let view = Anchor()
      view.isUserInteractionEnabled = false
      return view
    }

    func updateUIView(_ view: Anchor, context: Context) {
      view.isDown = isDown
      view.makeContent = { UIHostingController(rootView: content()) }
      view.update()
    }
  }
#endif
