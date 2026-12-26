import Foundation

#if os(macOS)
  import Observation
  import Synchronization

  /// How large everything in the window of the Mac is. macOS has no text size for apps, so this one has its own, as
  /// Messages does: letters, rows, cards and tables grow together by one factor, and the window then lays itself out
  /// like a smaller one. Every view that takes a size of the look is drawn again when it changes.
  public final class TextSize: Observable, Sendable {
    public static let steps: [CGFloat] = [0.9, 1, 1.1, 1.25, 1.4, 1.6, 1.8, 2]
    public static let shared = TextSize()

    private static let key = "textSize"
    private static let usual: CGFloat = 1

    private let registrar = ObservationRegistrar()
    private let value: Mutex<CGFloat>

    private init() {
      let kept = UserDefaults.standard.double(forKey: Self.key)
      value = Mutex(Self.steps.contains(kept) ? kept : Self.usual)
    }

    public private(set) var factor: CGFloat {
      get {
        registrar.access(self, keyPath: \.factor)
        return value.withLock { $0 }
      }
      set {
        registrar.withMutation(of: self, keyPath: \.factor) { value.withLock { $0 = newValue } }
      }
    }

    public var isUsual: Bool { factor == Self.usual }
    public var canGrow: Bool { factor < Self.steps.last ?? Self.usual }
    public var canShrink: Bool { factor > Self.steps.first ?? Self.usual }

    public func grow() { keep(Self.steps.first { $0 > factor }) }
    public func shrink() { keep(Self.steps.last { $0 < factor }) }
    public func reset() { keep(Self.usual) }

    /// For tests and pictures: what the owner chose stays as it is.
    public func show(_ factor: CGFloat) { self.factor = factor }

    /// Kept on this Mac only: another screen may want another size.
    private func keep(_ step: CGFloat?) {
      guard let step, step != factor else { return }
      factor = step
      UserDefaults.standard.set(Double(step), forKey: Self.key)
    }
  }
#endif

extension Compat {
  /// How large the owner of the Mac has everything, to notice when it changes. On a phone always 1.
  public static var growth: CGFloat {
    #if os(macOS)
      TextSize.shared.factor
    #else
      1
    #endif
  }

  /// A size of the look as large as the owner of the Mac wants it, to half a point. A phone has its own text size,
  /// and there it stays as it is.
  public static func grown(_ size: CGFloat) -> CGFloat {
    #if os(macOS)
      let factor = TextSize.shared.factor
      return factor == 1 ? size : (size * factor * 2).rounded() / 2
    #else
      size
    #endif
  }
}
