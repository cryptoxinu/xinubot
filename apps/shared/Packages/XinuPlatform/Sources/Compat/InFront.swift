import SwiftUI

extension View {
  /// Says at once and with each change whether the window that this lies in is in front. A phone shows one app at a
  /// time, so there it always is.
  public func onFront(_ tell: @escaping (Bool) -> Void) -> some View {
    #if canImport(UIKit)
      onAppear { tell(true) }
    #else
      modifier(FrontWindow(tell: tell))
    #endif
  }
}

#if !canImport(UIKit)
  private struct FrontWindow: ViewModifier {
    let tell: (Bool) -> Void
    @Environment(\.appearsActive) private var isInFront

    func body(content: Content) -> some View {
      content.onChange(of: isInFront, initial: true) { tell(isInFront) }
    }
  }
#endif
