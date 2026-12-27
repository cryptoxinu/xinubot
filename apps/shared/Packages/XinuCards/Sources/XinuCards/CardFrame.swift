import Look
import SwiftUI
import XinuCompat
import XinuProtocol
import XinuStore
import XinuSync
import XinuVerify

/// What every card has, whatever its kind: who made it, its state, the time left and its actions.
public struct CardFrame: View {
  private let card: CardRecord
  private let status: CardStatus
  fileprivate let bot: BotFace
  private let stage: Stage
  private let labels: Labels?
  private let thisDevice: DeviceId?
  private let fullScreen: Bool
  @Environment(\.redactionReasons) private var redaction
  /// Only the harness lets a module draw past its box, to find one that does.
  package var isBounded = true

  public init(
    card: CardRecord, status: CardStatus, bot: BotFace, stage: Stage, labels: Labels? = nil,
    thisDevice: DeviceId? = nil, fullScreen: Bool = false
  ) {
    self.card = card
    self.status = status
    self.bot = bot
    self.stage = stage
    self.labels = labels
    self.thisDevice = thisDevice
    self.fullScreen = fullScreen
  }

  public var body: some View {
    let loaded = stage.catalog.load(card)
    let look = fullScreen ? .bare : loaded?.look ?? .card
    let bar = ActionBar(
      actions: actions, status: status, place: look == .headed ? .corner : .foot,
      busy: stage.busy.contains(card.id)
    ) { action in Task { await stage.perform(action.effect, card: card) } }
    VStack(alignment: .leading, spacing: Space.card) {
      Group {
        if let loaded {
          ContentBox(
            isBounded: isBounded, fills: fullScreen || look.fills,
            room: loaded.look == .bare ? Shadow.cardReach : 0
          ) { width, textSize in
            let context = CardContext(
              card: card, status: status, bot: bot, stage: stage, isInTalk: !fullScreen,
              width: width, textSize: textSize)
            if fullScreen { loaded.detail(context) } else { loaded.row(context) }
          }
        } else {
          FallbackCard(text: card.fallback)
        }
      }
      .overlay(alignment: .topTrailing) {
        // Beside the middle of the two lines.
        if look == .headed { bar.padding(.top, Space.tight) }
      }
      footer
      if look != .headed { bar }
    }
    .font(Letters.message).foregroundStyle(Tint.ink)
    .modifier(CardShape(look: look))
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("card.\(card.kind)")
  }

  /// On the full screen itself there is nothing left to open.
  private var actions: [CardAction] {
    var status = status
    status.fillsInMessages = stage.host.fillsInMessages
    return stage.catalog.actions(card, status).filter { action in
      if fullScreen, case .open(Stage.cardSurface, _) = action.effect { return false }
      if !redaction.isEmpty, case .question = card.body, case .sendAgain = action.effect {
        return false
      }
      if fullScreen, case .draft = card.body, action.usesDraftWords { return false }
      return true
    }
    .map { status.isTryOut && $0.effect.needsApprovalKey ? $0.wouldAsk : $0 }
  }

  @ViewBuilder private var footer: some View {
    let state = Words.status(card, status, thisDevice: thisDevice)
    // A decision to sign says its time in its own head.
    let left =
      status.state == .open && card.kind != "approval"
      ? card.endsAt.flatMap { Words.timeLeft(until: Date(millis: $0), now: status.now) } : nil
    let words = ([state, left].compactMap(\.self) + (fullScreen ? Words.labels(labels) : []))
    if !words.isEmpty {
      Text(words.joined(separator: " · ")).font(Letters.small).foregroundStyle(Tint.text2)
        .fixedSize(horizontal: false, vertical: true)
    }
  }
}

extension CardAction {
  /// The editor draws these from the words on its screen, including changes still on this device.
  public var usesDraftWords: Bool {
    switch effect {
    case .sign(.draft), .openInMessages, .openOnX, .copy: true
    default: false
    }
  }
}

extension CardContext {
  public func draftActions(_ actions: [CardAction]) -> some View {
    ActionBar(
      actions: actions, status: status, place: .foot, busy: stage.busy.contains(card.id)
    ) { action in perform(action.effect) }
  }
}

extension CardRecord {
  /// When it stops waiting for the owner. Nil when it waits as long as it takes.
  public var endsAt: Millis? {
    switch body {
    case .approval(let body): body.expiresAt
    case .challenge(let body): body.pinnedUntil
    case .grantRenewal(let body): body.dueAt
    case .mandate(let body): body.dueAt
    default: nil
    }
  }
}

/// Where a module draws. It learns the width of the box, and what it draws beside the box is neither seen nor tapped: not
/// over the state and the actions, not over the composer, a header or a sheet.
private struct ContentBox<Content: View>: View {
  let isBounded: Bool
  /// As wide as the card, and not only as wide as its content.
  let fills: Bool
  /// Around the box, for the line and the shadow of a module that draws its own shape.
  let room: CGFloat
  @ViewBuilder let content: (CGFloat, DynamicTypeSize) -> Content
  @State private var width = Size.column
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    let drawn = content(width, textSize)
    if isBounded {
      drawn.frame(minWidth: 0, maxWidth: fills ? .infinity : nil, alignment: .leading)
        .clipShape(.rect.inset(by: -room)).contentShape(.rect)
        .onGeometryChange(for: CGFloat.self) {
          $0.size.width
        } action: {
          width = $0
        }
    } else {
      drawn
    }
  }
}

extension CardLook {
  fileprivate var fills: Bool {
    switch self {
    case .card, .headed: true
    case .bubble, .bare: false
    }
  }
}

/// Nothing that a module draws leaves its card, so it cannot lie over a neighbour.
private struct CardShape: ViewModifier {
  let look: CardLook

  func body(content: Content) -> some View {
    switch look {
    case .card, .headed:
      content.padding(.horizontal, Space.l).padding(.vertical, Space.l + 1).frame(
        maxWidth: .infinity, alignment: .leading
      )
      .clipped(to: .card).ground(.card)
    case .bubble:
      content.padding(.horizontal, Space.bubbleSide).padding(.vertical, Space.bubbleEdge)
        .clipped(to: .bubble).ground(.bubble)
    case .bare: content
    }
  }
}

/// For a kind this version does not know, or a body it cannot read. What the card says in words comes first.
struct FallbackCard: View {
  let text: String?

  private var said: String? { text.flatMap { $0.isEmpty ? nil : $0 } }

  var body: some View {
    HStack(alignment: said == nil ? .center : .top, spacing: Space.m) {
      Tile("exclamationmark.triangle")
      VStack(alignment: .leading, spacing: Space.hair) {
        if let said {
          Text(MarkedText.attributed(said))
          Text("Update the app to see all of it.").font(Letters.small).foregroundStyle(Tint.text2)
        } else {
          Text("This needs a newer app").font(Letters.message.medium)
          Text("Update Xinu Bot to see it.").font(Letters.second).foregroundStyle(Tint.text2)
        }
      }
    }
    .accessibilityElement(children: .combine)
  }
}

/// The actions of a card where the card itself is not drawn, in the list of what needs the owner.
public struct CardActs: View {
  private let card: CardRecord
  private let status: CardStatus
  private let stage: Stage
  private let later: (CardAction) -> Void

  /// `later` puts the card away, so that it can be taken back.
  public init(
    _ card: CardRecord, status: CardStatus, stage: Stage, later: @escaping (CardAction) -> Void
  ) {
    self.card = card
    self.status = status
    self.stage = stage
    self.later = later
  }

  public var body: some View {
    if case .question = card.body, status.state == .open, status.outbox == .held {
      // The owner's words stay in the talk. Open the whole question before offering to send them.
      Pill("Review answer", .pale, id: "inbox.review_answer") {
        stage.open(card.id, in: card.threadId)
      }
      .frame(maxWidth: .infinity, alignment: .trailing)
    } else {
      ActionBar(
        actions: stage.catalog.actions(card, status), status: status, place: .list,
        busy: stage.busy.contains(card.id)
      ) { action in
        if action.putsAway {
          later(action)
        } else {
          Task { await stage.perform(action.effect, card: card) }
        }
      }
    }
  }
}

/// The actions of a card: one pill, and words left of it. Answers to choose from are rows with a key.
struct ActionBar: View {
  let actions: [CardAction]
  let status: CardStatus
  let place: Place
  let busy: Bool
  let perform: (CardAction) -> Void
  @State private var asking: CardAction?

  enum Place {
    /// Under what the card says.
    case foot
    /// In the corner of the card, beside its title.
    case corner
    /// Under a question in the list of what needs the owner, where short answers stand side by side.
    case list
  }

  /// More than three side by side cannot be told apart at a glance.
  private static let shown = 3

  var body: some View {
    if !actions.isEmpty {
      VStack(alignment: .leading, spacing: Space.s) {
        if actions.contains(where: { $0.style == .choice }) {
          if place == .list {
            ViewThatFits(in: .horizontal) {
              HStack(spacing: Space.l) {
                // An own answer is written in the talk itself.
                ForEach(actions.filter { $0.answers }) { action in
                  Pill(.pale, id: "action.\(action.id)") {
                    tap(action)
                  } words: {
                    Text(exactly: action.title).fixedSize()
                  }
                }
              }
              .frame(maxWidth: .infinity, alignment: .trailing)
              choices
            }
          } else {
            choices
          }
        } else if place == .corner {
          HStack(spacing: Space.l) { ForEach(actions) { button($0) } }
        } else {
          row
        }
        if let reason = actions.compactMap({ Words.disabled($0.effect, status) }).first {
          Text(reason).font(Letters.small).foregroundStyle(Tint.text2)
        }
      }
      .disabled(busy)
      .confirmationDialog(
        asking.flatMap(\.confirm).map { Text($0) } ?? Text(verbatim: ""),
        isPresented: Binding(get: { asking != nil }, set: { if !$0 { asking = nil } }),
        titleVisibility: .visible, presenting: asking
      ) { action in
        Button(role: action.style == .destructive ? .destructive : nil) {
          perform(action)
        } label: {
          Text(action.title)
        }
      }
    }
  }

  private var choices: some View {
    ChoiceList {
      ForEach(Array(actions.enumerated()), id: \.element.id) { index, action in
        ChoiceRow(
          key: ChoiceRow.key(index), text: Text(exactly: action.title), id: "action.\(action.id)"
        ) { tap(action) }
      }
    }
    .pickedByLetters(actions.count) { tap(actions[$0]) }
  }

  private var row: some View {
    let main = actions.first { $0.style == .main }
    let others = actions.filter { $0.id != main?.id }
    let room = main == nil ? Self.shown : Self.shown - 1
    let words = others.count > room ? Array(others.prefix(room - 1)) : others
    let hidden = others.dropFirst(words.count)
    // The first of two words stands apart from the pill, so that the row reads as a side step and a decision.
    let far = main != nil && words.count > 1 ? words.first : nil
    return Acts {
      if let far { button(far) }
    } words: {
      ForEach(words.filter { $0.id != far?.id }) { button($0) }
      if !hidden.isEmpty { more(Array(hidden)) }
    } main: {
      if let main { button(main) }
    }
  }

  private func more(_ actions: [CardAction]) -> some View {
    WordMenu(id: "action.more") {
      ForEach(actions) { action in
        Button(role: action.style == .destructive ? .destructive : nil) {
          tap(action)
        } label: {
          Text(action.title)
        }
        .disabled(Words.disabled(action.effect, status) != nil)
      }
    } words: {
      Label("More", systemImage: "ellipsis").labelStyle(.iconOnly)
    }
  }

  @ViewBuilder private func button(_ action: CardAction) -> some View {
    let id = "action.\(action.id)"
    Group {
      if action.style == .main {
        Pill(id: id) {
          tap(action)
        } words: {
          Text(exactly: action.title)
        }
      } else {
        let isQuiet = action.symbol == nil
        WordButton(action.style == .destructive ? .danger : isQuiet ? .quiet : .ink, id: id) {
          tap(action)
        } words: {
          HStack(spacing: Space.xs) {
            if let symbol = action.symbol {
              Image(systemName: symbol).font(Letters.wordSymbol).accessibilityHidden(true)
            }
            Text(exactly: action.title)
          }
        }
      }
    }
    .disabled(Words.disabled(action.effect, status) != nil)
  }

  private func tap(_ action: CardAction) {
    if action.confirm == nil { perform(action) } else { asking = action }
  }
}

extension CardAction {
  /// It puts the card away without what the card asks for. A question or a draft simply goes on waiting, so it has none.
  public var putsAway: Bool { ["deny", "dismiss"].contains(id) }
  /// It puts the card away and changes nothing: what counted goes on, and the same can be asked again.
  public var isNotNow: Bool { putsAway && !ends }

  fileprivate var answers: Bool { if case .answer = effect { true } else { false } }
}

/// What a page that a bot made is called, and when it was read.
public struct PageTitle: PreferenceKey, Equatable, Sendable {
  public let title: String
  public let note: String?

  public static let defaultValue: PageTitle? = nil

  public static func reduce(value: inout PageTitle?, nextValue: () -> PageTitle?) {
    value = value ?? nextValue()
  }
}

extension View {
  /// The header over this page shows the face of the bot with this title.
  public func pageTitle(_ title: String, note: String? = nil) -> some View {
    preference(key: PageTitle.self, value: PageTitle(title: title, note: note))
  }
}

/// A card on its own screen: a sheet with the name of its kind, or a page with the header that every page has.
public struct CardScreen<Menu: View>: View {
  private let frame: CardFrame
  private let kind: String
  private let isPage: Bool
  private let close: () -> Void
  private let menu: Menu
  @State private var title: PageTitle?

  /// `menu` stands at the end of the header of a page.
  public init(
    _ frame: CardFrame, kind: String, isPage: Bool, close: @escaping () -> Void,
    @ViewBuilder menu: () -> Menu = { EmptyView() }
  ) {
    self.frame = frame
    self.kind = kind
    self.isPage = isPage
    self.close = close
    self.menu = menu()
  }

  public var body: some View {
    if isPage {
      ScrollView {
        frame.padding(.horizontal, Compat.isPhone ? Space.page : Space.xxl)
          .padding(.vertical, Compat.isPhone ? Space.m : Space.xl)
          .frame(maxWidth: KitSize.pageWidest).frame(maxWidth: .infinity)
      }
      .onPreferenceChange(PageTitle.self) { title = $0 }
      .safeAreaBar(edge: .top, spacing: 0) {
        HeaderBar {
          // The window of the Mac has its own way back.
          if Compat.isPhone {
            RoundButton("Back", "chevron.left", id: "card.back", action: close)
          }
        } middle: {
          TitlePill(frame.bot, title: title?.title ?? kind, note: title?.note)
        } trailing: {
          menu
        }
        .padding(.bottom, Space.s)
      }
      .background(Tint.canvas)
    } else {
      ScrollView {
        frame.padding(Space.page).frame(maxWidth: Size.column).frame(maxWidth: .infinity)
      }
      .background(Tint.canvas).navigationTitle(kind)
    }
  }
}
