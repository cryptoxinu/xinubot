import Foundation
import Look
import Observation
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync

/// What the page needs of the open app.
@MainActor
protocol WishesHost: AnyObject, Sendable {
  var link: LinkState { get }
  func wishes() async throws -> WishesAnswer
}

extension Workspace: WishesHost {}

/// What the bots were asked for and no tool can do yet. The list stays on the owner's own machines: it leaves them only
/// through the share sheet of the system, as the words that stand here (R-126).
enum WishesSurface: Surface {
  nonisolated static let id = "wishes"

  @ViewBuilder static func screen(_ parameters: [String: String], _ context: SurfaceContext)
    -> some View
  {
    if let host = context.stage.host as? any WishesHost {
      WishesPage(model: WishesModel(host: host))
    }
  }
}

/// The list as the daemon has it now. The app keeps none of it.
@MainActor @Observable
final class WishesModel {
  @ObservationIgnored let host: any WishesHost
  private(set) var wishes: [WishRecord]?
  /// One sentence, when the list cannot be read.
  private(set) var problem: String?

  init(host: any WishesHost) { self.host = host }

  func load() async {
    do {
      wishes = try await host.wishes().wishes
      problem = nil
    } catch is CancellationError {} catch { problem = Words.problem(error) }
  }
}

enum WishWords {
  /// The tool's own words, or its names where it has none.
  static func title(_ wish: WishRecord) -> String { wish.what ?? names(wish) }

  static func names(_ wish: WishRecord) -> String {
    // The daemon keeps no name of what a connected server offers.
    if wish.tool == "connector" { return "Something in a connected app" }
    return "\(Words.space(wish.tool.replacing("_", with: "-"))): \(wish.operation)"
  }

  static func times(_ count: Int) -> String { count == 1 ? "Once" : "\(count) times" }

  /// What is passed on: the row and nothing of a talk.
  static func shared(_ wish: WishRecord) -> String {
    let names = "\(wish.kind.rawValue) \(wish.tool).\(wish.operation) ×\(wish.count)"
    return wish.what.map { "\(names): \($0)" } ?? names
  }
  static func shared(_ wishes: [WishRecord]) -> String {
    wishes.map { shared($0) }.joined(separator: "\n")
  }
}

struct WishesPage: View {
  @State private var model: WishesModel

  init(model: WishesModel) { _model = State(initialValue: model) }

  var body: some View {
    SidePage("Wishes", id: "wishes") {
      VStack(alignment: .leading, spacing: 0) {
        if let problem = model.problem {
          Banner(Text(verbatim: problem)).padding(.horizontal, Space.page)
            .frame(maxWidth: .infinity)
        }
        if let wishes = model.wishes {
          Text(
            wishes.isEmpty
              ? "Nothing yet. What you ask for and no bot can do is counted here."
              : "What you asked for and no bot can do yet. The list stays with you unless you share it."
          )
          .font(Letters.second).foregroundStyle(Tint.text2)
          .fixedSize(horizontal: false, vertical: true)
          .padding(.horizontal, Space.page).padding(.bottom, Space.s)
          ForEach(Array(wishes.enumerated()), id: \.offset) { _, wish in row(wish) }
        } else if model.problem == nil {
          ComingRows("Loading your wishes")
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.top, Space.m)
    } buttons: {
      if let wishes = model.wishes, !wishes.isEmpty {
        share(WishWords.shared(wishes)) {
          Text("Share").font(Letters.second.medium).foregroundStyle(Tint.ink)
            .frame(minWidth: Size.touch, minHeight: Size.touch).contentShape(.rect)
        }
        .buttonStyle(RowStyle())
        .accessibilityIdentifier("wishes.share")
      }
    }
    .refreshable { await model.load() }
    .task(id: model.host.link.isLive) { await model.load() }
  }

  private func row(_ wish: WishRecord) -> some View {
    VStack(alignment: .leading, spacing: Space.hair) {
      // A connected server names its tools as it likes.
      Text(MarkedText.attributed(WishWords.title(wish))).font(Letters.message.medium)
        .foregroundStyle(Tint.ink)
      Text(verbatim: WishWords.times(wish.count)).font(Letters.second).foregroundStyle(Tint.text2)
    }
    .fixedSize(horizontal: false, vertical: true)
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, Space.page).padding(.vertical, Space.ten)
    .contentShape(.rect)
    .contextMenu {
      share(WishWords.shared(wish)) { Label("Share", systemImage: "square.and.arrow.up") }
    }
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("wish.\(wish.tool).\(wish.operation)")
  }

  private func share(_ words: String, @ViewBuilder label: () -> some View) -> some View {
    ShareLink(item: words, label: label)
  }
}
