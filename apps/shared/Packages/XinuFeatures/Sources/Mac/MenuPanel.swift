import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// What the panel leaves to the app around it.
@MainActor
public struct MenuActs {
  let showMain: () -> Void
  let ask: () -> Void
  let quit: () -> Void
  let close: () -> Void
  /// Nil where this app takes no notes of a meeting.
  let meetings: MeetingDesk?
  /// Nil where this app listens for no name.
  let wake: WakeDesk?

  public init(
    showMain: @escaping () -> Void, ask: @escaping () -> Void, quit: @escaping () -> Void,
    close: @escaping () -> Void, meetings: MeetingDesk? = nil,
    wake: WakeDesk? = nil
  ) {
    (self.showMain, self.ask, self.quit, self.close) = (showMain, ask, quit, close)
    (self.meetings, self.wake) = (meetings, wake)
  }
}

/// Under the item in the menu bar: what needs the owner, the pinned bots, and the ways in. It offers a no and never a
/// yes. The arrow keys and Return reach every row.
public struct MenuPanel: View {
  private let around: MacAround
  private let acts: MenuActs
  @State private var at: Row?
  @State private var asksPause = false
  @State private var problem: String?
  @FocusState private var hasKeys: Bool

  enum Row: Hashable {
    case login(Bool)
    case need(CardId)
    case bot(Slug)
    case ask, meeting, wake, pause, pauseNow, main, settings, quit
  }

  public init(around: MacAround, acts: MenuActs) { (self.around, self.acts) = (around, acts) }

  public var body: some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      if around.options.asksLogin { login }
      if let open = around.open {
        needs(open)
        pins(open)
        Hairline().padding(.vertical, Space.xs)
        row(.ask, "Ask", "text.bubble", key: around.options.hotKey.words)
        meeting
        pause(open)
      } else if isTakingNotes {
        // Behind the lock it can be ended all the same.
        meeting
      }
      // Whoever sees the sign can end it here, behind the lock too.
      if isListening { row(.wake, "Stop listening for names", "ear") }
      row(.main, "Open Xinu Bot", "macwindow")
      if around.open != nil { row(.settings, "Settings", "slider.horizontal.3") }
      row(.quit, "Quit", "power")
      if let problem {
        Text(verbatim: problem).font(Letters.small).foregroundStyle(Tint.danger)
          .padding(.horizontal, Space.m)
      }
    }
    .padding(Space.s)
    .frame(width: Size.Mac.menuPanel)
    .background(Tint.canvas)
    .tint(Tint.ink)
    .environment(\.avatarsHoldStill, true)
    .focusable().focusEffectDisabled().focused($hasKeys)
    .onAppear { hasKeys = true }
    .onKeyPress(.downArrow) { step(1) }
    .onKeyPress(.upArrow) { step(-1) }
    .onKeyPress(.return) { act() }
    .onKeyPress(.space) { act() }
    .onEscape { acts.close() }
    .accessibilityElement(children: .contain).accessibilityIdentifier("menu")
  }

  // MARK: The parts

  private var login: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text("Still here in the menu bar. Open me when you log in?")
        .font(Letters.row).foregroundStyle(Tint.ink).fixedSize(horizontal: false, vertical: true)
      HStack(spacing: Space.s) {
        ForEach([true, false], id: \.self) { yes in
          Button {
            go(.login(yes))
          } label: {
            Text(yes ? "Yes" : "No").font(Letters.act.medium).foregroundStyle(Tint.ink)
              .padding(.horizontal, Space.m).frame(minHeight: Size.pillSmall)
          }
          .buttonStyle(HoverStyle(.row, isOpen: at == .login(yes)))
          .accessibilityIdentifier(yes ? "menu.login.yes" : "menu.login.no")
        }
      }
    }
    .padding(Space.m).frame(maxWidth: .infinity, alignment: .leading).ground(.marked)
    .accessibilityElement(children: .contain).accessibilityIdentifier("menu.login")
  }

  /// While the Mac is not heard, nobody knows whether something needs the owner. What was known last still stands there.
  static func isSureOfNothing(_ open: OpenAround) -> Bool {
    open.roster.needs.isEmpty && LinkWords(open.workspace) == nil
  }

  @ViewBuilder private func needs(_ open: OpenAround) -> some View {
    if let away = LinkWords(open.workspace) {
      HStack(spacing: Space.ten) {
        Image(systemName: away.symbol).font(Letters.wordSymbol).frame(width: Size.mark)
          .accessibilityHidden(true)
        Text(away.title).font(Letters.second).fixedSize(horizontal: false, vertical: true)
      }
      .foregroundStyle(Tint.text2)
      .padding(.horizontal, Space.m).padding(.vertical, Space.s)
      .accessibilityElement(children: .combine).accessibilityIdentifier("menu.away")
    }
    if Self.isSureOfNothing(open) {
      Text("Nothing needs you").font(Letters.second).foregroundStyle(Tint.text2)
        .padding(.horizontal, Space.m).padding(.vertical, Space.s)
    } else if !open.roster.needs.isEmpty {
      ScrollView {
        VStack(alignment: .leading, spacing: 0) {
          ForEach(open.roster.needs, id: \.id) { need($0, open) }
        }
      }
      .frame(maxHeight: Size.Mac.menuList).fixedSize(horizontal: false, vertical: true)
    }
  }

  private func need(_ card: CardRecord, _ open: OpenAround) -> some View {
    let bot = open.roster.face(of: card.threadId)
    let row = Row.need(card.id)
    return HStack(spacing: 0) {
      Button {
        go(row)
      } label: {
        SideRow(
          bot, title: "\(bot.name), \(Words.kind(card.kind))", state: .needs,
          line: NeedWords.whole(card), rank: .needs,
          time: card.endsAt.flatMap {
            Words.timeLeft(until: Date(millis: $0), now: open.workspace.now(), isShort: true)
          })
      }
      .accessibilityElement(children: .combine).accessibilityIdentifier("menu.need.\(card.kind)")
      if let no = open.notNow(for: card) {
        WordButton("Not now", id: "menu.not_now") { putOff(card, no, open) }
          .keyboardShortcut(at == row ? KeyboardShortcut("d", modifiers: .command) : nil)
          .padding(.trailing, Space.s)
      } else if open.outbox[card.id] != nil {
        Text("Sent").font(Letters.small).foregroundStyle(Tint.text2).padding(.trailing, Space.m)
      }
    }
    .buttonStyle(HoverStyle(.row, isOpen: at == row))
  }

  @ViewBuilder private func pins(_ open: OpenAround) -> some View {
    if !open.roster.pinned.isEmpty {
      HStack(alignment: .top, spacing: Space.hair) {
        ForEach(open.roster.pinned) { entry in
          let state = open.roster.state(entry)
          Button {
            go(.bot(entry.id))
          } label: {
            SidePin(entry.face, state: state, isOpen: at == .bot(entry.id))
          }
          .buttonStyle(HoverStyle(.pin, isOpen: at == .bot(entry.id)))
          .botLabel(entry, state: state, line: open.roster.line(entry), time: nil)
        }
      }
    }
  }

  private var isTakingNotes: Bool { acts.meetings?.now != nil }
  private var isListening: Bool { acts.wake?.isOn == true }

  @ViewBuilder private var meeting: some View {
    if let desk = acts.meetings {
      row(
        .meeting, desk.now == nil ? "Take meeting notes" : "End meeting notes",
        desk.now == nil ? "record.circle" : "stop.circle")
      if desk.now != nil {
        Text(verbatim: MeetingWords.reminder).font(Letters.small).foregroundStyle(Tint.text2)
          .fixedSize(horizontal: false, vertical: true).padding(.horizontal, Space.m)
          .accessibilityIdentifier("menu.meeting.reminder")
      }
      if let trouble = desk.now?.trouble {
        Text(verbatim: MeetingWords.trouble(trouble)).font(Letters.small)
          .foregroundStyle(Tint.text2).fixedSize(horizontal: false, vertical: true)
          .padding(.horizontal, Space.m)
      }
    }
  }

  @ViewBuilder private func pause(_ open: OpenAround) -> some View {
    if open.workspace.link == .paused {
      Text("Everything is paused").font(Letters.second).foregroundStyle(Tint.text2)
        .padding(.horizontal, Space.m).padding(.vertical, Space.tight)
    } else if asksPause {
      row(.pauseNow, "Pause now? Your bots stop until you say so.", "pause.fill")
    } else {
      row(.pause, "Pause everything", "pause").disabled(open.workspace.link != .live)
    }
  }

  private func row(
    _ row: Row, _ title: LocalizedStringKey, _ symbol: String, key: String? = nil
  ) -> some View {
    Button {
      go(row)
    } label: {
      HStack(spacing: Space.ten) {
        Image(systemName: symbol).font(Letters.wordSymbol).frame(width: Size.mark)
          .accessibilityHidden(true)
        Text(title).font(Letters.row).frame(maxWidth: .infinity, alignment: .leading)
        if let key { KeyWords(key) }
      }
      .foregroundStyle(Tint.ink)
      .padding(.horizontal, Space.m).frame(minHeight: Size.pill)
    }
    .buttonStyle(HoverStyle(.row, isOpen: at == row))
    .accessibilityIdentifier("menu.\(row)")
  }

  // MARK: The keys

  /// Every row that does something now, from the top.
  private var rows: [Row] {
    var all: [Row] = around.options.asksLogin ? [.login(true), .login(false)] : []
    if let open = around.open {
      all += open.roster.needs.map { .need($0.id) } + open.roster.pinned.map { .bot($0.id) }
      all.append(.ask)
      if acts.meetings != nil { all.append(.meeting) }
      if open.workspace.link == .live { all.append(asksPause ? .pauseNow : .pause) }
    } else if isTakingNotes {
      all.append(.meeting)
    }
    if isListening { all.append(.wake) }
    all.append(.main)
    if around.open != nil { all.append(.settings) }
    return all + [.quit]
  }

  private func step(_ by: Int) -> KeyPress.Result {
    let rows = rows
    let now = at.flatMap { rows.firstIndex(of: $0) }
    at = rows[now.map { min(max($0 + by, 0), rows.count - 1) } ?? (by > 0 ? 0 : rows.count - 1)]
    return .handled
  }

  private func act() -> KeyPress.Result {
    guard let at else { return .ignored }
    go(at)
    return .handled
  }

  // MARK: What a row does

  private func go(_ row: Row) {
    switch row {
    case .login(let yes):
      around.options.answerLogin(yes)
      (at, problem) = (nil, around.options.loginProblem)
      if yes, around.options.login == .waitsForSystem { around.options.showLoginSettings() }
    case .need(let id):
      guard let card = around.open?.roster.needs.first(where: { $0.id == id }) else { return }
      leave { around.client.destination = .card(card.id, in: card.threadId) }
    case .bot(let slug):
      let talk = around.open?.roster.entry(slug)?.toOpen?.id
      leave {
        if let talk { around.client.destination = .thread(talk) } else { around.desk.open(slug) }
      }
    case .ask:
      acts.close()
      acts.ask()
    case .meeting:
      // It stays open at the beginning, for the word that is to be said to the others.
      if isTakingNotes { acts.close() }
      acts.meetings?.startOrEnd(in: nil)
    case .wake:
      acts.wake?.set(all: false)
      at = nil
    case .pause: (asksPause, at) = (true, .pauseNow)
    case .pauseNow: pauseNow()
    case .main: leave {}
    case .settings: leave { around.desk.goToSettings() }
    case .quit: acts.quit()
    }
  }

  private func leave(_ then: () -> Void) {
    acts.close()
    acts.showMain()
    then()
  }

  /// It is said now or not at all, and never kept for later.
  private func pauseNow() {
    guard let workspace = around.open?.workspace else { return }
    (asksPause, at) = (false, nil)
    Task { do { try await workspace.pause() } catch { problem = Words.problem(error) } }
  }

  private func putOff(_ card: CardRecord, _ no: CardAction, _ open: OpenAround) {
    Task { await open.stage.perform(no.effect, card: card) }
  }
}
