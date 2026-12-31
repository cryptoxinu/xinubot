import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync

/// The day on one screen: what is due, what is ready, and one line each for what was done and what made no sound. Code on
/// the Mac puts it together, and nothing on it sets anything.
struct TodayPage: View {
  let roster: RosterModel
  let stage: Stage
  let go: (Place) -> Void
  @Environment(\.openURL) private var openURL

  private var model: TodayModel { roster.today }
  private var workspace: Workspace { roster.workspace }
  private var now: Date { workspace.now() }

  var body: some View {
    SidePage("Today", id: "today", isList: true) {
      LazyVStack(alignment: .leading, spacing: 0) {
        if let today = model.today {
          if !workspace.link.isLive { age(today) }
          if today.quiet { quiet(today) }
          ForEach(Array(today.parts.enumerated()), id: \.offset) { _, part in
            if let heading = TodayWords.heading(part) { GroupLabel("\(heading)") }
            ForEach(part.rows, id: \.id) { row($0) }
          }
        } else if let problem = model.problem {
          Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.text2)
            .padding(.horizontal, Space.page).padding(.top, Space.l)
        } else if workspace.link.isLive {
          ComingRows("Your day is on its way")
        } else {
          Text("Your Mac cannot be reached, and nothing of the day is kept here yet.")
            .font(Letters.second).foregroundStyle(Tint.text2)
            .padding(.horizontal, Space.page).padding(.top, Space.l)
        }
      }
    } buttons: {
    }
    .saysDone(stage)
    .task(id: workspace.link.isLive) {
      await model.lookAtNotices()
      if workspace.link.isLive { await model.load() }
    }
  }

  private func age(_ today: Today) -> some View {
    NoteLine(
      symbol: "clock",
      text: Text(
        verbatim: TodayWords.age(today, holdsReminders: model.holdsReminders, now: now))
    )
    .padding(.horizontal, Space.page).padding(.vertical, Space.ten)
    .accessibilityElement(children: .combine).accessibilityIdentifier("today.age")
  }

  @ViewBuilder private func quiet(_ today: Today) -> some View {
    let isFirstDay = today.parts.isEmpty && today.next == nil
    Hero(
      roster.pinned.first?.face ?? .app, state: .done, title: Text("Nothing needs you"),
      line: isFirstDay
        ? Text("Your reminders and what your bots find for you will stand here.") : nil
    )
    .padding(.vertical, Space.xl)
    .accessibilityElement(children: .combine).accessibilityIdentifier("today.quiet")
    if let next = today.next {
      GroupLabel("Next")
      row(next)
    }
  }

  private func row(_ row: TodayRow) -> some View {
    DayRow(
      id: "today.\(row.id)", title: row.title, line: row.why,
      time: TodayWords.time(of: row, now: now), acts: acts(row), more: more(row),
      mark: model.mark(row), open: way(row)
    ) {
      Tile(TodayWords.symbol(row.kind))
    }
  }

  private func acts(_ row: TodayRow) -> [DayAct] {
    row.actions.compactMap { action in
      TodayWords.name(action, of: row).map { words in
        DayAct(id: "\(row.id).\(action.rawValue)", words: words) {
          Task { await model.act(action, on: row, stage) }
        }
      }
    }
  }

  private func more(_ row: TodayRow) -> [DayAct] {
    var acts: [DayAct] = []
    for choice in row.repairs ?? [] {
      guard let line = choice.line, NoticedAct.known.contains(choice.act) else { continue }
      acts.append(
        DayAct(id: "\(row.id).repair.\(line)", words: choice.label) {
          Task { await model.repair(choice, on: row, stage) }
        })
    }
    if row.more.contains(.notRight), row.on?.findId != nil {
      acts.append(
        DayAct(id: "\(row.id).not_right", words: "Not right") {
          Task { await model.notRight(row, stage) }
        })
    }
    if row.more.contains(.less), let item = row.on?.cardId {
      acts.append(
        DayAct(id: "\(row.id).less", words: "Less like this") {
          Task { await model.hear(.less, of: item, stage) }
        })
    }
    if row.more.contains(.openSource), let url = FindModule.link(row.on?.url) {
      acts.append(DayAct(id: "\(row.id).open_source", words: "Open the mail") { openURL(url) })
    }
    return acts
  }

  /// Where a tap leads: to the list, to the card, to the reminder itself while it has no card, or to its talk.
  private func way(_ row: TodayRow) -> (() -> Void)? {
    guard let on = row.on else { return nil }
    switch on.screen {
    case .inbox: return { go(.inbox) }
    case .heldBack: return { go(.heldBack) }
    case .activity: return { go(.activity) }
    case .wiki:
      guard let space = on.itemId else { return nil }
      return { go(.surface(WikiSurface.route(space))) }
    case .unknown, nil: break
    }
    if let card = on.cardId { return { stage.open(card, in: on.threadId) } }
    if on.firingId == nil, let route = TodayAct.route(on) {
      return {
        stage.surface = SurfaceRoute(
          surface: ReminderSurface.id, parameters: ["route": route, "text": row.title])
      }
    }
    return on.threadId.map { thread in { go(.thread(thread)) } }
  }
}
