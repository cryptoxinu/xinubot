import SwiftUI

extension View {
  /// Gives a field of the system the keyboard each time it is called, also as it appears. Whoever had the keyboard loses
  /// it at once: what is typed for a search must never land in a message, where Return would send it.
  @ViewBuilder public func takesKeyboard(
    calls: Int, _ isTyping: FocusState<Bool>.Binding
  ) -> some View {
    #if os(iOS)
      onChange(of: calls, initial: true) { isTyping.wrappedValue = true }
    #else
      background { KeyboardCall(calls: calls, isTyping: isTyping).accessibilityHidden(true) }
    #endif
  }
}

#if os(macOS)
  import AppKit

  private struct KeyboardCall: NSViewRepresentable {
    let calls: Int
    let isTyping: FocusState<Bool>.Binding

    func makeNSView(context: Context) -> KeyboardCallView { KeyboardCallView() }

    func updateNSView(_ view: KeyboardCallView, context: Context) {
      view.take = { isTyping.wrappedValue = $0 }
      view.calls = calls
      view.answer()
    }

    static func dismantleNSView(_ view: KeyboardCallView, coordinator: ()) { view.stop() }
  }

  /// A wish for the keyboard is lost when the field is not in its window yet, so it is said again until somebody has it.
  private final class KeyboardCallView: NSView {
    var take: (Bool) -> Void = { _ in }
    var calls = 0
    private var answered: Int?
    private var asking: Task<Void, Never>?

    override func viewDidMoveToWindow() {
      super.viewDidMoveToWindow()
      answer()
    }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    func answer() {
      guard let window, calls != answered else { return }
      answered = calls
      window.makeFirstResponder(nil)
      asking?.cancel()
      asking = Task { [weak self] in
        for _ in 0..<50 {
          guard let self, self.isWaiting else { return }
          self.take(true)
          try? await Task.sleep(for: .milliseconds(30))
          guard !Task.isCancelled, self.isWaiting else { return }
          self.take(false)
          await Task.yield()
        }
      }
    }

    func stop() { asking?.cancel() }

    /// Nobody types: neither this field nor one that the owner went to meanwhile.
    private var isWaiting: Bool {
      guard let window else { return false }
      return !(window.firstResponder is NSText)
    }
  }
#endif
