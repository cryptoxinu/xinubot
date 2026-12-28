import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol

/// Every place that would be blacked out for good. The talk only says how many there are: "These are all" stands below
/// the pages, so nobody agrees to a list that they did not see (L50b).
public enum RedactReviewModule: CardModule {
  public static let kind = CardKind.redactReview

  public static func model(_ card: CardRecord) throws -> RedactReviewCard {
    guard case .redactReview(let body) = card.body else { throw WrongBody() }
    return body
  }

  public static func actions(_ model: RedactReviewCard, _ status: CardStatus) -> [CardAction] { [] }

  public static func row(_ model: RedactReviewCard, _ context: CardContext) -> some View {
    VStack(alignment: .leading, spacing: Space.m) {
      RedactHead(model: model)
      if context.isOpen, model.answer == nil {
        Pill("Look at the pages", id: "redact.open", action: context.open)
      }
    }
  }

  public static func detail(_ model: RedactReviewCard, _ context: CardContext) -> some View {
    RedactPages(model: model, context: context)
  }

  static func title(_ model: RedactReviewCard) -> String {
    model.answer == .all ? "You agreed to these places" : "Are these all the places?"
  }

  /// "4 places on 2 pages of Contract.pdf"
  static func line(_ model: RedactReviewCard) -> String {
    let name = model.name.isEmpty ? "the file" : model.name
    let places = model.places.count
    guard places > 0 else { return "No place is marked in \(name) yet" }
    let pages = Set(model.places.map(\.page)).count
    return "\(places == 1 ? "1 place" : "\(places) places") on "
      + "\(pages == 1 ? "1 page" : "\(pages) pages") of \(name)"
  }

  /// Something was found there and nobody can tell where it stands.
  static func look(_ model: RedactReviewCard) -> String? {
    guard let pages = model.look, !pages.isEmpty else { return nil }
    let names = pages.map(String.init).formatted(.list(type: .and))
    return pages.count == 1
      ? "Something on page \(names) could not be placed. Please mark it there."
      : "Something on pages \(names) could not be placed. Please mark it there."
  }

  static func all(_ model: RedactReviewCard) -> ActionEffect {
    .answer(CardAnswerBody(action: "all", ["digest": .string(model.digest)]))
  }

  /// "This one stays": the place with this number in the list, from 0, goes off it.
  static func wrong(_ model: RedactReviewCard, place: Int) -> ActionEffect {
    .answer(
      CardAnswerBody(
        action: "wrong", ["digest": .string(model.digest), "place": .integer(Int64(place))]))
  }

  static func missing(_ model: RedactReviewCard, page: Int, area: PageArea) -> ActionEffect {
    .answer(
      CardAnswerBody(
        action: "missing",
        [
          "digest": .string(model.digest), "page": .integer(Int64(page)),
          "area": .object([
            "left": .number(area.left), "top": .number(area.top), "right": .number(area.right),
            "bottom": .number(area.bottom),
          ]),
        ]))
  }

  /// What a finger drew over a page of this size, in parts of it. Nil for a touch that marks nothing.
  static func area(from start: CGPoint, to end: CGPoint, on size: CGSize) -> PageArea? {
    guard size.width > 0, size.height > 0 else { return nil }
    func part(_ place: CGFloat, of whole: CGFloat) -> Double {
      Double(min(max(place / whole, 0), 1))
    }
    let area = PageArea(
      left: part(min(start.x, end.x), of: size.width),
      top: part(min(start.y, end.y), of: size.height),
      right: part(max(start.x, end.x), of: size.width),
      bottom: part(max(start.y, end.y), of: size.height))
    let isDrawn = abs(end.x - start.x) >= Space.xs && abs(end.y - start.y) >= Space.xs
    return isDrawn && area.right > area.left && area.bottom > area.top ? area : nil
  }
}

private struct RedactHead: View {
  let model: RedactReviewCard

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      TileRow(
        "rectangle.fill", title: Text(verbatim: RedactReviewModule.title(model)),
        line: Text(MarkedText.attributed(RedactReviewModule.line(model))).exactly())
      if model.answer == nil, let look = RedactReviewModule.look(model) {
        NoteLine(
          symbol: "exclamationmark.circle", text: Text(verbatim: look), tint: Tint.ink)
      }
    }
  }
}

private struct RedactPages: View {
  let model: RedactReviewCard
  let context: CardContext
  /// The page on which the owner marks a place, or takes a mark off. The others still scroll.
  @State private var marking: Int?
  @State private var clearing: Int?
  /// The pages that could not be shown. Nobody can agree to what is on them.
  @State private var unseen: Set<Int> = []

  private var takesAnswer: Bool { context.isOpen && model.answer == nil }

  var body: some View {
    LazyVStack(alignment: .leading, spacing: Space.l) {
      RedactHead(model: model)
      ForEach(model.pages, id: \.page) { page in
        VStack(alignment: .leading, spacing: Space.s) {
          Text("Page \(page.page)").font(Letters.second).foregroundStyle(Tint.text2)
          RedactPageView(
            page: page, places: places(on: page.page), stage: context.stage,
            isMarking: takesAnswer && marking == page.page,
            isClearing: takesAnswer && clearing == page.page
          ) { seen in
            if seen { unseen.remove(page.page) } else { unseen.insert(page.page) }
          } mark: { area in
            marking = nil
            context.perform(RedactReviewModule.missing(model, page: page.page, area: area))
          } clear: { place in
            clearing = nil
            context.perform(RedactReviewModule.wrong(model, place: place))
          }
          if takesAnswer, !unseen.contains(page.page) {
            markButton(page.page)
            if marking != page.page, !places(on: page.page).isEmpty { clearButton(page.page) }
          }
        }
      }
      if takesAnswer { foot }
    }
    // A new list came: what was begun on the old one is over.
    .onChange(of: model.digest) { (marking, clearing) = (nil, nil) }
  }

  /// Each with its number in the whole list.
  private func places(on page: Int) -> [NumberedPlace] {
    model.places.enumerated().filter { $0.element.page == page }
      .map { NumberedPlace(number: $0.offset, area: $0.element.area) }
  }

  @ViewBuilder private func markButton(_ page: Int) -> some View {
    if marking == page {
      NoteLine(
        symbol: "hand.draw", text: Text("Draw over the place that is missing."), tint: Tint.ink)
      Pill("Stop marking", .pale, size: .small, id: "redact.stop.\(page)") { marking = nil }
    } else if clearing != page {
      Pill("Something is missing here", .pale, size: .small, id: "redact.mark.\(page)") {
        (marking, clearing) = (page, nil)
      }
    }
  }

  @ViewBuilder private func clearButton(_ page: Int) -> some View {
    if clearing == page {
      NoteLine(
        symbol: "hand.tap", text: Text("Tap a marked place that should stay readable."),
        tint: Tint.ink)
      Pill("Leave them marked", .pale, size: .small, id: "redact.leave.\(page)") { clearing = nil }
    } else {
      Pill("Something should stay", .pale, size: .small, id: "redact.clear.\(page)") {
        (marking, clearing) = (nil, page)
      }
    }
  }

  @ViewBuilder private var foot: some View {
    if !unseen.isEmpty {
      NoteLine(
        symbol: "exclamationmark.circle",
        text: Text("Not every page could be shown, so you cannot agree yet."), tint: Tint.ink)
    }
    NoteLine(
      symbol: "info.circle",
      text: Text("What is blacked out cannot be brought back in the new file. Yours stays."))
    Pill("These are all", size: .large, id: "redact.all") {
      context.perform(RedactReviewModule.all(model))
    }
    .disabled(!unseen.isEmpty || model.places.isEmpty)
  }
}

private struct NumberedPlace: Identifiable {
  let number: Int
  let area: PageArea
  var id: Int { number }
}

private struct RedactPageView: View {
  let page: RedactPage
  let places: [NumberedPlace]
  let stage: Stage
  let isMarking: Bool
  let isClearing: Bool
  let seen: (Bool) -> Void
  let mark: (PageArea) -> Void
  let clear: (Int) -> Void
  @State private var image: Image?
  @State private var isGone = false
  @State private var drawn: PageArea?

  var body: some View {
    Group {
      if let image {
        image.resizable().scaledToFit()
          .overlay { GeometryReader { place in boxes(place.size) } }
          .overlay { Rectangle().stroke(Tint.hairline, lineWidth: Size.line) }
          .accessibilityElement(children: isClearing ? .contain : .ignore)
          .accessibilityLabel(Text("Page \(page.page)"))
          .accessibilityValue(
            Text(places.count == 1 ? "1 place is marked" : "\(places.count) places are marked"))
      } else if isGone {
        NoteLine(symbol: "doc", text: Text("This page could not be shown."))
      } else {
        Tint.fillSoft.frame(height: Size.document).overlay { ProgressView() }
          .accessibilityLabel(Text("Page \(page.page)")).accessibilityValue("Loading")
      }
    }
    .accessibilityIdentifier("redact.page.\(page.page)")
    .task(id: "\(page.picture) \(stage.host.link.isLive)") { await load() }
  }

  @ViewBuilder private func boxes(_ size: CGSize) -> some View {
    ZStack(alignment: .topLeading) {
      ForEach(places) { box($0.area, size) }
      if isClearing {
        ForEach(Array(places.enumerated()), id: \.element.id) { taking($1, $0 + 1, size) }
      }
      if let drawn { box(drawn, size) }
      if isMarking {
        Color.clear.contentShape(.rect).highPriorityGesture(
          DragGesture(minimumDistance: 0)
            .onChanged {
              drawn = RedactReviewModule.area(from: $0.startLocation, to: $0.location, on: size)
            }
            .onEnded {
              let area = RedactReviewModule.area(
                from: $0.startLocation, to: $0.location, on: size)
              drawn = nil
              if let area { mark(area) }
            })
      }
    }
    .frame(width: size.width, height: size.height, alignment: .topLeading)
  }

  /// A line of small print is lower than a finger, so what takes the tap is never smaller than one.
  private func taking(_ place: NumberedPlace, _ count: Int, _ size: CGSize) -> some View {
    let area = place.area
    return Button {
      clear(place.number)
    } label: {
      Image(systemName: "xmark.circle.fill").font(Letters.second).foregroundStyle(Tint.danger)
        .frame(
          width: max(Size.touch, (area.right - area.left) * size.width),
          height: max(Size.touch, (area.bottom - area.top) * size.height)
        )
        .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityLabel(Text("Take off mark \(count) of \(places.count)"))
    .accessibilityIdentifier("redact.place.\(place.number)")
    .position(
      x: (area.left + area.right) / 2 * size.width, y: (area.top + area.bottom) / 2 * size.height)
  }

  /// The words below stay readable, so the owner sees what goes.
  private func box(_ area: PageArea, _ size: CGSize) -> some View {
    Rectangle().fill(Tint.scrim)
      .overlay { Rectangle().stroke(Tint.danger, lineWidth: Size.quote) }
      .frame(
        width: max(0, area.right - area.left) * size.width,
        height: max(0, area.bottom - area.top) * size.height
      )
      .offset(x: area.left * size.width, y: area.top * size.height)
  }

  private func load() async {
    guard image == nil else { return }
    // The owner opened these pages, so each is loaded whatever its size.
    guard let data = try? await stage.host.blob(page.picture),
      let picture = await Compat.talkPicture(data, longest: Int(Size.column) * 3)
    else {
      if stage.host.link.isLive, !Task.isCancelled {
        isGone = true
        seen(false)
      }
      return
    }
    (image, isGone) = (picture.image, false)
    seen(true)
  }
}
