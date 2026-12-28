import SwiftUI

/// Moves the scroll view that a SwiftUI `ScrollView` is made of, at once and without ending a scroll that is running.
/// `ScrollPosition` only asks for a move, and a talk that is under a finger or still coasts can swallow that.
///
/// It lies in the content: `.background(alignment: .top) { handle.view }`.
@MainActor public final class ScrollHandle {
  #if canImport(UIKit)
    fileprivate weak var inside: UIView?
    private weak var found: UIScrollView?
  #else
    fileprivate weak var inside: NSView?
    private weak var found: NSScrollView?
  #endif

  public init() {}

  public var view: some View {
    HandleView(handle: self).frame(width: 0, height: 0).accessibilityHidden(true)
  }

  #if canImport(UIKit)
    private var scroll: UIScrollView? {
      if found == nil {
        var view = inside?.superview
        while let one = view, !(one is UIScrollView) { view = one.superview }
        found = view as? UIScrollView
      }
      return found
    }

    public var y: CGFloat { scroll?.contentOffset.y ?? 0 }

    /// Setting the property, unlike `setContentOffset(_:animated:)`, leaves the finger and the swing alone.
    public func move(by way: CGFloat) { scroll?.contentOffset.y += way }
  #else
    private var scroll: NSScrollView? {
      if found == nil { found = inside?.enclosingScrollView }
      return found
    }

    public var y: CGFloat { scroll?.contentView.bounds.minY ?? 0 }

    public func move(by way: CGFloat) {
      guard let scroll else { return }
      let clip = scroll.contentView
      clip.scroll(to: CGPoint(x: clip.bounds.minX, y: clip.bounds.minY + way))
      scroll.reflectScrolledClipView(clip)
    }
  #endif
}

private struct HandleView {
  let handle: ScrollHandle
}

#if canImport(UIKit)
  import UIKit

  extension HandleView: UIViewRepresentable {
    func makeUIView(context: Context) -> UIView {
      let view = UIView()
      view.isUserInteractionEnabled = false
      handle.inside = view
      return view
    }
    func updateUIView(_ view: UIView, context: Context) { handle.inside = view }
  }
#else
  import AppKit

  extension HandleView: NSViewRepresentable {
    func makeNSView(context: Context) -> NSView {
      let view = NSView()
      handle.inside = view
      return view
    }
    func updateNSView(_ view: NSView, context: Context) { handle.inside = view }
  }
#endif
