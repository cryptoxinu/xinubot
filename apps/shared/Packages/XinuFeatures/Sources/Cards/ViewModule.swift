import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuKit
import XinuProtocol
import XinuStore
import XinuSync

/// A screen that a bot composed. The card names it, the daemon has it, and the kit alone decides how it looks.
public enum ViewModule: CardModule {
  public static let kind = CardKind.view
  /// Its picture reaches to the edges of the card, so the kit draws the distances.
  public static let look = CardLook.bare
  public static let opensAsPage = true

  public static func model(_ card: CardRecord) throws -> ViewCard {
    guard case .view(let body) = card.body else { throw WrongBody() }
    return body
  }

  /// Those of the view stand in it.
  public static func actions(_ model: ViewCard, _ status: CardStatus) -> [CardAction] { [] }

  public static func row(_ model: ViewCard, _ context: CardContext) -> some View {
    ShownView(body: model, context: context, place: .card)
  }

  public static func detail(_ model: ViewCard, _ context: CardContext) -> some View {
    ShownView(body: model, context: context, place: .page)
  }
}

/// A view in one of its places, read from the daemon or from the copy on this device.
struct ShownView: View {
  enum Place { case card, page, panel }

  let context: CardContext
  let place: Place
  @State private var reader: ViewReader
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  init(body: ViewCard, context: CardContext, place: Place) {
    self.context = context
    self.place = place
    sent = body
    _reader = State(initialValue: ViewReader(body, context))
  }

  private let sent: ViewCard

  var body: some View {
    let model = reader.model
    Group {
      if reader.isMissing {
        MissingView(words: context.card.fallback, retry: { reader.read() })
          .modifier(Ground(isCard: place == .card))
      } else {
        switch place {
        case .card:
          KitCard(model, bot: context.bot, act: act).modifier(Ground(isCard: true))
        case .page:
          KitRead(model) { read in
            KitPage(model, bot: context.bot, act: act).pageTitle(model.view.title, note: read)
          }
        case .panel: KitPanel(model, bot: context.bot, act: act)
        }
      }
    }
    .animation(Motion.unless(reduceMotion, Motion.settle), value: reader.model.view.rev)
    .animation(Motion.unless(reduceMotion), value: reader.model.changed)
    .environment(\.kitPictures, reader.pictures)
    .modifier(PictureViewer(shown: $reader.picture, stage: context.stage))
    .onChange(of: model.state) { reader.keep($1) }
    .task(id: sent.rev) { await reader.follow(sent.rev) }
  }

  private func act(_ outgoing: KitOutgoing) {
    if case .open = outgoing, place == .card { context.open() } else { reader.take(outgoing) }
  }

  private struct Ground: ViewModifier {
    let isCard: Bool

    func body(content: Content) -> some View {
      if isCard {
        content.frame(maxWidth: .infinity, alignment: .leading).clipped(to: .card).ground(.card)
      } else {
        content
      }
    }
  }
}

/// The view is on the other computer, and that cannot be reached. Its words came with the card.
private struct MissingView: View {
  /// What the view says in words, made by the daemon.
  let words: String?
  let retry: () -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      if let words {
        Text(MarkedText.attributed(words)).font(Letters.message).foregroundStyle(Tint.ink)
          .fixedSize(horizontal: false, vertical: true)
      }
      HStack(spacing: Space.s) {
        NoteLine(symbol: "wifi.slash", text: Text("The rest is on your Mac."))
          .frame(maxWidth: .infinity, alignment: .leading)
        QuietAction(.tryNow, id: "view.tryNow", action: retry)
      }
    }
    .padding(Space.l)
  }
}

/// A picture of a view in the viewer of the system.
private struct PictureViewer: ViewModifier {
  @Binding var shown: Sha256?
  let stage: Stage
  @State private var file: URL?

  func body(content: Content) -> some View {
    content.quickLookPreview($file)
      .onChange(of: shown) { _, sha in
        guard let sha else { return }
        shown = nil
        Task {
          do {
            file = try stage.host.viewerCopy(await stage.host.blob(sha), named: "Picture.jpg")
          } catch { stage.problem = Words.problem(error) }
        }
      }
      .onChange(of: file) { old, new in
        if let old, new == nil {
          try? FileManager.default.removeItem(at: old.deletingLastPathComponent())
        }
      }
  }
}
