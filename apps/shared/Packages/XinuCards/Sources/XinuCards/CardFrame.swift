import Look
import SwiftUI
import XinuCompat
import XinuProtocol
import XinuSync
import XinuVerify

import struct Look.BotLook

/// What every card has, whatever its kind: who made it, its state, the time left and its actions.
public struct CardFrame: View {
  private let card: CardRecord
  private let status: CardStatus
  fileprivate let bot: BotLook
  private let stage: Stage
  private let labels: Labels?
  private let thisDevice: DeviceId?
  private let fullScreen: Bool

  public init(
    card: CardRecord, status: CardStatus, bot: BotLook, stage: Stage, labels: Labels? = nil,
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
    let context = CardContext(
      card: card, status: status, bot: bot, stage: stage, isInTalk: !fullScreen)
    let look = fullScreen ? .bare : loaded?.look ?? .card
    let bar = ActionBar(
      actions: actions, status: status, place: look == .headed ? .corner : .foot,
      busy: stage.busy.contains(card.id)
    ) { context.perform($0) }
    VStack(alignment: .leading, spacing: Space.card) {
      HStack(alignment: .top, spacing: Space.m) {
        Group {
          if let loaded {
            if fullScreen { loaded.detail(context) } else { loaded.row(context) }
          } else {
            FallbackCard(words: card.fallback)
          }
        }
        .frame(maxWidth: look == .headed ? .infinity : nil, alignment: .leading)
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
    stage.catalog.actions(card, status).filter { action in
      if fullScreen, case .open(Stage.cardSurface, _) = action.effect { false } else { true }
    }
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

extension CardRecord {
  /// When it stops waiting for the owner. Nil when it waits as long as it takes.
  public var endsAt: Millis? {
    switch body {
    case .approval(let body): body.expiresAt
    case .challenge(let body): body.pinnedUntil
    case .grantRenewal(let body): body.dueAt
    default: nil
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

/// For a kind this version does not know, or a body it cannot read.
struct FallbackCard: View {
  /// What the card says in words, where its maker gave some.
  let words: String?

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      if let words {
        Text(MarkedText.attributed(words)).font(Letters.message)
          .fixedSize(horizontal: false, vertical: true)
      }
      HStack(spacing: Space.m) {
        Tile("exclamationmark.triangle")
        VStack(alignment: .leading, spacing: 0) {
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

  public init(_ card: CardRecord, status: CardStatus, stage: Stage) {
    self.card = card
    self.status = status
    self.stage = stage
  }

  public var body: some View {
    ActionBar(
      actions: stage.catalog.actions(card, status), status: status, place: .list,
      busy: stage.busy.contains(card.id)
    ) { effect in Task { await stage.perform(effect, card: card) } }
  }
}

/// The actions of a card: one pill, and words left of it. Answers to choose from are rows with a key.
struct ActionBar: View {
  let actions: [CardAction]
  let status: CardStatus
  let place: Place
  let busy: Bool
  let perform: (ActionEffect) -> Void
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
                    Text(action.title).fixedSize()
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
          perform(action.effect)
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
          key: ChoiceRow.key(index), text: Text(action.title), id: "action.\(action.id)"
        ) { tap(action) }
      }
    }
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
          Text(action.title)
        }
      } else {
        WordButton(action.style == .destructive ? .danger : .quiet, id: id) {
          tap(action)
        } words: {
          Text(action.title)
        }
      }
    }
    .disabled(Words.disabled(action.effect, status) != nil)
  }

  private func tap(_ action: CardAction) {
    if action.confirm == nil { perform(action.effect) } else { asking = action }
  }
}

extension CardAction {
  fileprivate var answers: Bool { if case .answer = effect { true } else { false } }
}

/// What a page that a bot made is called, and when it was read.
struct PageTitle: PreferenceKey, Equatable {
  let title: String
  let note: String?

  static let defaultValue: PageTitle? = nil

  static func reduce(value: inout PageTitle?, nextValue: () -> PageTitle?) {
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
public struct CardScreen: View {
  private let frame: CardFrame
  private let kind: String
  private let isPage: Bool
  private let close: () -> Void
  @State private var title: PageTitle?

  public init(_ frame: CardFrame, kind: String, isPage: Bool, close: @escaping () -> Void) {
    self.frame = frame
    self.kind = kind
    self.isPage = isPage
    self.close = close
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
          RoundButton("Back", "chevron.left", id: "card.back", action: close)
        } middle: {
          TitlePill(frame.bot, title: title?.title ?? kind, note: title?.note)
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
