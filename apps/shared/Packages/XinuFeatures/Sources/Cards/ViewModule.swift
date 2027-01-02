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
  /// Asked for in full size.
  @State private var picture: Sha256?
  /// A tap that waits for a yes.
  @State private var asking: Asking?
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(KeptViewsModel.self) private var kept: KeptViewsModel?

  init(body: ViewCard, context: CardContext, place: Place) {
    self.context = context
    self.place = place
    sent = body
    _reader = State(initialValue: ViewReader.of(body, context))
  }

  private let sent: ViewCard

  var body: some View {
    let model = reader.model
    Group {
      if let why = reader.missing {
        MissingView(
          words: reader.fallback(context.card), why: why, retry: { reader.read() }
        )
        .modifier(Ground(isCard: place == .card))
      } else {
        switch place {
        case .card:
          VStack(alignment: .leading, spacing: 0) {
            KitCard(model, bot: context.bot, act: act)
            KeptViewFoot(id: sent.viewId, bot: context.bot, stage: context.stage)
              .padding(.horizontal, KitSpace.edgeSide).padding(.bottom, KitSpace.edgeBottom)
          }
          .modifier(Ground(isCard: true))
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
    .environment(\.kitTimers, context.stage.timers)
    .modifier(ShownPicture(shown: $picture, stage: context.stage))
    .confirmationDialog(
      Text(verbatim: asking?.words ?? ""),
      isPresented: Binding(get: { asking != nil }, set: { if !$0 { asking = nil } }),
      titleVisibility: .visible, presenting: asking
    ) { asked in
      Button("Yes") { reader.take(asked.tap) }
    }
    .onChange(of: model.state) { reader.keep($1) }
    .task(
      id: Moment(
        rev: sent.rev, isKept: kept?.view(sent.viewId) != nil,
        hasWords: context.card.fallback != nil)
    ) {
      await reader.follow(sent.rev)
    }
  }

  /// One that was removed is on this device no more, and one that is brought back is read again.
  private struct Moment: Equatable {
    let rev: Int
    let isKept: Bool
    let hasWords: Bool
  }

  private struct Asking {
    let words: String
    let tap: KitOutgoing
  }

  private func act(_ outgoing: KitOutgoing) {
    if let words = reader.question(outgoing) {
      asking = Asking(words: words, tap: outgoing)
      return
    }
    switch outgoing {
    case .open where place == .card: context.open()
    case .picture(let sha): picture = sha
    default: reader.take(outgoing)
    }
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

extension Stage {
  /// The timers of all views. A card and its page show the same one, and it goes on when neither is seen.
  var timers: KitTimers {
    lasting("kit.timers") {
      let timers = KitTimers(StageBell(host: host))
      Task { await timers.recover() }
      return timers
    }
  }
}

@MainActor private struct StageBell: KitBell {
  let host: any StageHost

  func ring(_ id: String, title: String, body: String, at date: Date) async -> Bool {
    await host.ring(id, title: title, body: body, at: date)
  }
  func silence(_ ids: [String]) async { await host.silence(ids) }
  func waiting() async -> [String] { await host.ringing() }
}

/// The view is on the other computer, and that does not give it. Its words came with the card.
private struct MissingView: View {
  /// What the view says in words, made by the daemon.
  let words: String?
  let why: KitFreshness.Why
  let retry: () -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      if let words {
        Text(MarkedText.attributed(words)).font(Letters.message).foregroundStyle(Tint.ink)
          .fixedSize(horizontal: false, vertical: true)
      }
      HStack(spacing: Space.s) {
        note.frame(maxWidth: .infinity, alignment: .leading)
        QuietAction(.tryNow, id: "view.tryNow", action: retry)
      }
    }
    .padding(Space.l)
  }

  private var note: NoteLine {
    if case .because(let words) = why {
      return NoteLine(symbol: "exclamationmark.triangle", text: Text(verbatim: words))
    }
    return NoteLine(symbol: "wifi.slash", text: Text("The rest is on your Mac."))
  }
}

/// A picture of a view in the viewer of the system.
struct ShownPicture: ViewModifier {
  @Binding var shown: Sha256?
  let stage: Stage
  @State private var file: URL?

  /// The viewer of the system goes by the end of the name. What a file is stands in its first bytes.
  static func name(of data: Data) -> String {
    let head = Array(data.prefix(12))
    guard head.count == 12 else { return "Picture.jpg" }
    let letters = { (range: Range<Int>) in String(decoding: head[range], as: UTF8.self) }
    if letters(4..<8) == "ftyp" {
      switch letters(8..<12) {
      case "qt  ": return "Clip.mov"
      case "heic", "heix", "mif1", "msf1", "heif": return "Picture.heic"
      case "avif", "avis": return "Picture.avif"
      default: return "Clip.mp4"
      }
    }
    if letters(1..<4) == "PNG" { return "Picture.png" }
    if letters(0..<4) == "GIF8" { return "Picture.gif" }
    return letters(8..<12) == "WEBP" ? "Picture.webp" : "Picture.jpg"
  }

  func body(content: Content) -> some View {
    content.quickLookPreview($file)
      .onChange(of: shown) { _, sha in
        guard let sha else { return }
        shown = nil
        Task {
          do {
            let data = try await stage.host.blob(sha)
            file = try await stage.host.viewerCopy(data, named: Self.name(of: data))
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
