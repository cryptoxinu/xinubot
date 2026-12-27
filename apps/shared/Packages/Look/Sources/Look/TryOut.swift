import SwiftUI
import XinuCompat

extension EnvironmentValues {
  /// Everything here shows the try-out on the Mac, and not the owner's bots (R-569).
  @Entry public var isTryOut = false
}

/// Stands over every page and every sheet of a try-out, so that nobody takes it for the real bots.
public struct TryOutBand: View {
  /// Nil on a sheet, which is closed first.
  private let leave: (() -> Void)?
  @Environment(\.dynamicTypeSize) private var textSize

  public init(leave: (() -> Void)? = nil) { self.leave = leave }

  public var body: some View {
    let layout =
      textSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(spacing: Space.tight)) : AnyLayout(HStackLayout(spacing: Space.m))
    layout {
      HStack(spacing: Space.s) {
        Image(systemName: "flask").font(Letters.wordSymbol).accessibilityHidden(true)
        Text("Try-out. Nothing is sent.").font(Letters.detail.medium)
          .fixedSize(horizontal: false, vertical: true)
      }
      .accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
      .accessibilityIdentifier("tryout.band")
      if let leave {
        Pill("Leave", .pale, size: .small, id: "tryout.leave", action: leave)
          .accessibilityHint("Goes back to your bots")
      }
    }
    .foregroundStyle(Tint.ink)
    .dynamicTypeSize(...DynamicTypeSize.accessibility3)
    .padding(.horizontal, Space.l).padding(.vertical, Space.tight)
    .frame(maxWidth: .infinity, minHeight: Size.banner)
    .background(Tint.side, ignoresSafeAreaEdges: [.top, .horizontal])
    .overlay(alignment: .bottom) { Tint.hairline.frame(height: Size.line) }
    // Read before the page below it.
    .accessibilitySortPriority(1)
  }
}

/// The band over a sheet. The grabber of the sheet lies above its words.
struct TryOutSheet: ViewModifier {
  @Environment(\.isTryOut) private var isTryOut

  func body(content: Content) -> some View {
    if isTryOut {
      VStack(spacing: 0) {
        TryOutBand().padding(.top, Space.l)
        content
      }
      .accessibilityElement(children: .contain)
    } else {
      content
    }
  }
}
