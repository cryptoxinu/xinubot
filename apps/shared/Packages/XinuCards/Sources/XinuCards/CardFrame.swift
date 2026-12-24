import SwiftUI
import XinuProtocol
import XinuSync
import XinuVerify

/// What every card has, whatever its kind: who made it, its state, the time left and its actions.
public struct CardFrame: View {
  private let card: CardRecord
  private let status: CardStatus
  private let bot: BotFace
  private let stage: Stage
  private let labels: Labels?
  private let thisDevice: DeviceId?
  private let fullScreen: Bool
  /// Only the harness lets a module draw past its box, to find one that does.
  var isBounded = true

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
    VStack(alignment: .leading, spacing: Space.m) {
      header(canOpen: loaded != nil && !fullScreen && !isSigned)
      if let loaded {
        ContentBox(isBounded: isBounded) { width, textSize in
          let context = CardContext(
            card: card, status: status, bot: bot, stage: stage, width: width, textSize: textSize)
          if fullScreen { loaded.detail(context) } else { loaded.row(context) }
        }
      } else {
        FallbackCard(text: card.fallback)
      }
      footer
      ActionBar(
        actions: actions, status: status,
        busy: stage.busy.contains(card.id)
      ) { effect in Task { await stage.perform(effect, card: card) } }
    }
    .padding(fullScreen ? 0 : Space.l)
    .modifier(CardShape(isDrawn: !fullScreen))
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("card.\(card.kind)")
  }

  /// On the full screen itself there is nothing left to open.
  private var actions: [CardAction] {
    stage.catalog.actions(card, status).filter { action in
      if fullScreen, case .open(Stage.cardSurface, _) = action.effect { false } else { true }
    }
  }

  /// Its content belongs on the signing sheet, never on a second full screen that looks like one.
  private var isSigned: Bool { ["approval", "grant_renewal", "mandate"].contains(card.kind) }

  private func header(canOpen: Bool) -> some View {
    HStack(spacing: Space.s) {
      BotTitle(bot, line: Words.kind(card.kind))
      Spacer(minLength: 0)
      if canOpen {
        Button {
          stage.opened = card.id
        } label: {
          IconLabel(
            "Open full screen", "arrow.up.left.and.arrow.down.right", font: Letters.lineButton)
        }
        .buttonStyle(.plain).foregroundStyle(Tint.quiet)
        .padding(-Space.m)
      }
    }
  }

  @ViewBuilder private var footer: some View {
    let state = Words.status(card, status, thisDevice: thisDevice)
    let left =
      status.state == .open
      ? expiry.flatMap { Words.timeLeft(until: $0, now: status.now) } : nil
    let words = ([state, left].compactMap(\.self) + (fullScreen ? Words.labels(labels) : []))
    if !words.isEmpty {
      Text(words.joined(separator: " · ")).font(Letters.note).foregroundStyle(Tint.quiet)
        .fixedSize(horizontal: false, vertical: true)
    }
  }

  private var expiry: Date? {
    switch card.body {
    case .approval(let body): Date(millis: body.expiresAt)
    case .challenge(let body): Date(millis: body.pinnedUntil)
    case .grantRenewal(let body): Date(millis: body.dueAt)
    case .mandate(let body): body.dueAt.map { Date(millis: $0) }
    default: nil
    }
  }
}

/// Where a module draws. It learns the width of the box, and what it draws beside the box is neither seen nor tapped: not
/// over the state and the actions, not over the composer, a header or a sheet.
private struct ContentBox<Content: View>: View {
  let isBounded: Bool
  @ViewBuilder let content: (CGFloat, DynamicTypeSize) -> Content
  @State private var width = Size.reading
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    let drawn = content(width, textSize)
    if isBounded {
      drawn.frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
        .clipped().contentShape(.rect)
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

/// Nothing that a module draws leaves its card, so it cannot lie over a neighbour.
private struct CardShape: ViewModifier {
  let isDrawn: Bool

  func body(content: Content) -> some View {
    if isDrawn { content.ground(.card).clipped(to: .card) } else { content }
  }
}

/// For a kind this version does not know, or a body it cannot read. What the card says in words comes first.
struct FallbackCard: View {
  let text: String?

  var body: some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      if let text, !text.isEmpty {
        Text(MarkedText.attributed(text)).font(Letters.text)
        Text("Update the app to see all of it.").font(Letters.note).foregroundStyle(Tint.quiet)
      } else {
        Text("Update the app").font(Letters.lead)
        Text("This version cannot show this card.").font(Letters.text).foregroundStyle(Tint.quiet)
      }
    }
  }
}

/// The actions of a card, side by side while they fit and below each other when they do not.
struct ActionBar: View {
  let actions: [CardAction]
  let status: CardStatus
  let busy: Bool
  let perform: (ActionEffect) -> Void
  @State private var asking: CardAction?

  /// More than three side by side cannot be told apart at a glance.
  private static let shown = 3

  var body: some View {
    if !actions.isEmpty {
      VStack(alignment: .leading, spacing: Space.s) {
        if actions.contains(where: { $0.style == .choice }) {
          VStack(spacing: Space.s) { ForEach(actions) { choice($0) } }
        } else {
          ButtonRow { buttons }
        }
        if let reason = actions.compactMap({ Words.disabled($0.effect, status) }).first {
          Text(reason).font(Letters.note).foregroundStyle(Tint.quiet)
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

  @ViewBuilder private var buttons: some View {
    let first = actions.count > Self.shown ? Array(actions.prefix(Self.shown - 1)) : actions
    ForEach(first) { button($0) }
    if first.count < actions.count {
      QuietMenu(.card, id: "action.more") {
        ForEach(actions.dropFirst(first.count)) { action in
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
  }

  private func choice(_ action: CardAction) -> some View {
    ChoiceRow(Text(action.title), id: "action.\(action.id)") { tap(action) }
  }

  private func button(_ action: CardAction) -> some View {
    let id = "action.\(action.id)"
    return Group {
      if action.style == .main {
        MainButton(.card, id: id) {
          tap(action)
        } words: {
          Text(action.title)
        }
      } else {
        QuietButton(.card, role: action.style == .destructive ? .destructive : nil, id: id) {
          tap(action)
        } words: {
          Text(action.title)
        }
      }
    }
    .lineLimit(1)
    .tint(action.style == .destructive ? Tint.bad : Tint.accent)
    .disabled(Words.disabled(action.effect, status) != nil)
  }

  private func tap(_ action: CardAction) {
    if action.confirm == nil { perform(action.effect) } else { asking = action }
  }
}

/// A card on its own screen.
public struct CardScreen: View {
  private let frame: CardFrame
  private let title: String

  public init(_ frame: CardFrame, title: String) {
    self.frame = frame
    self.title = title
  }

  public var body: some View {
    ScrollView {
      frame.padding(Space.l).frame(maxWidth: Size.reading).frame(maxWidth: .infinity)
    }
    .navigationTitle(title)
  }
}
