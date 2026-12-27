import SwiftUI
import XinuCompat

extension EnvironmentValues {
  /// Everything here shows the try-out on the Mac, and not the owner's bots (R-569).
  @Entry public var isTryOut = false
  /// Which copy that is.
  @Entry public var tryOutKind = TryOutKind()
}

/// What an owner has to know of the copy that they look at.
public struct TryOutKind: Equatable, Sendable {
  public var version: String?
  /// What its bots may cost, in words. Nil: they ask no model.
  public var limit: String?

  public init(version: String? = nil, limit: String? = nil) {
    self.version = version
    self.limit = limit
  }

  /// With a model the questions of its bots leave the Mac, so nobody may read here that nothing does.
  public var title: String {
    limit == nil ? "Try-out. Nothing is sent." : "Try-out. Only your models are asked."
  }
  public var line: String {
    [
      version.map { "Version \($0)." },
      limit.map { "What they are asked leaves your Mac, and costs up to \($0)." }
        ?? "Its bots do not answer.",
    ].compactMap(\.self).joined(separator: " ")
  }
}

/// Stands over every page and every sheet of a try-out, so that nobody takes it for the real bots.
public struct TryOutBand: View {
  /// Nil on a sheet, which is closed first.
  private let leave: (() -> Void)?
  @Environment(\.dynamicTypeSize) private var textSize
  @Environment(\.tryOutKind) private var kind

  public init(leave: (() -> Void)? = nil) { self.leave = leave }

  public var body: some View {
    let layout =
      textSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(spacing: Space.tight)) : AnyLayout(HStackLayout(spacing: Space.m))
    layout {
      HStack(spacing: Space.s) {
        Image(systemName: "flask").font(Letters.wordSymbol).accessibilityHidden(true)
        VStack(alignment: .leading, spacing: 0) {
          Text(verbatim: kind.title).font(Letters.detail.medium)
          // A sheet has the short words alone. It stands over a page that says the rest.
          if leave != nil { Text(verbatim: kind.line).font(Letters.detail) }
        }
        .fixedSize(horizontal: false, vertical: true)
      }
      .accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
      .accessibilityIdentifier("tryout.band")
      if let leave {
        Pill("Leave", .pale, size: .small, id: "tryout.leave", action: leave)
          .accessibilityHint("Goes back to your bots. The try-out stays until you delete it.")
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
