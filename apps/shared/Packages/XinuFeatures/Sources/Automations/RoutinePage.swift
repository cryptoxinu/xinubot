import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// One routine as a sentence, in which each part that can be changed is a pill.
enum RoutineSurface: Surface {
  static let id = "routine"
  static let opensAsPage = true

  static func route(_ bot: Slug, _ slug: Slug) -> SurfaceRoute {
    SurfaceRoute(surface: id, parameters: ["bot": bot, "slug": slug])
  }

  static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> some View {
    Group {
      if let bot = parameters["bot"], let slug = parameters["slug"] {
        RoutinePage(RoutineModel(bot: bot, slug: slug, stage: context.stage))
      }
    }
  }
}

struct RoutinePage: View {
  @State private var model: RoutineModel
  /// The part of which the whole text stands below the sentence.
  @State private var reads: RoutinePart?
  @Environment(\.botFaces) private var faces

  init(_ model: RoutineModel) { _model = State(initialValue: model) }

  private var list: RoutinesModel { model.list }
  private var stage: Stage { list.stage }
  private var face: BotFace { faces.first { $0.slug == model.bot } ?? .app }

  var body: some View {
    SidePage("\(title)", id: "routine", isList: true) {
      if let view = model.view {
        VStack(alignment: .leading, spacing: Space.l) {
          OutOfReach(host: stage.host, age: list.age, problem: list.problem, now: list.now)
            .padding(.horizontal, -Space.page)
          content(view)
        }
        .padding(.horizontal, Space.page).padding(.top, Space.l)
      } else if let problem = list.problem {
        Hero(face, state: .asleep, title: Text("Routine unavailable"), line: Text(address: problem))
          .padding(.top, Space.xxl)
        Pill("Try again", size: .large, id: "routine.retry") { Task { await model.load() } }
          .padding(.top, Space.xl)
      } else if list.isLoaded {
        Hero(face, title: Text("This routine is no longer there")).padding(.top, Space.xxl)
      } else {
        ComingRows("Loading the routine")
      }
    } buttons: {
      if let view = model.view { RoutineButtons(model: model, view: view) }
    }
    .refreshable { await model.load() }
    .followsRoutines(stage) { await model.load() }
  }

  private var title: String {
    model.view.map { MarkedText.legible($0.name) } ?? RoutineWords.title
  }

  @ViewBuilder private func content(_ view: AutomationView) -> some View {
    Abreast(alignment: .center, spacing: Space.s) {
      HStack(spacing: Space.s) {
        Avatar(face, size: Size.Avatar.header).accessibilityHidden(true)
        Text(verbatim: face.slug == view.bot ? face.name : Words.space(view.bot))
          .font(Letters.message.medium)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      RoutineSwitch(view: view, model: list)
    }
    if let theirs = model.theirs {
      Text("It was changed on another device while you were changing it here.")
        .font(Letters.message).fixedSize(horizontal: false, vertical: true)
      version("There", theirs)
      if let draft = model.draft { version("Here", draft) }
    } else if let draft = model.draft {
      RoutineSentence(model: model, draft: draft, reads: $reads) { words in
        Task { await list.sayInWords(view, words) }
      }
      .disabled(model.isSaving)
      if let minds = model.minds {
        Text(verbatim: minds).font(Letters.second)
          .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("routine.minds")
      }
      if let reads, let whole = draft.whole(reads) {
        Text(MarkedText.attributed(whole)).font(Letters.message).textSelection(.enabled)
          .fixedSize(horizontal: false, vertical: true)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, Space.l).padding(.vertical, Space.card).ground(.bubble)
          .accessibilityIdentifier("routine.whole")
      }
    } else if list.age.isCopy {
      // All of it was never read here, or was changed since.
      Text(verbatim: "It starts \(view.when).").font(Letters.lead)
        .fixedSize(horizontal: false, vertical: true)
    } else if model.problem == nil {
      ComingRows("Loading the routine").padding(.horizontal, -Space.page)
    }
    if let problem = model.problem {
      Text(address: problem.words).font(Letters.second).foregroundStyle(Tint.danger)
        .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("routine.problem")
    } else if let saved = model.saved, !model.isChanged {
      Text(verbatim: saved).font(Letters.second).accessibilityIdentifier("routine.saved")
    }
    RoutineHolds(view: view, model: list)
    RoutineFacts(view: view, now: list.now, isEditing: model.isChanged)
    RoutineActs(view: view, model: list)
    RoutineSaid(view: view, model: list)
    ActRow {
      WordButton("\(RoutineWords.sayIt)", .ink, id: "routine.say") {
        Task { await list.sayInWords(view) }
      }
      if model.draft?["gate"] != nil {
        WordButton("\(RoutineWords.tryCheck)", .ink, id: "routine.check") {
          Task { await list.sayInWords(view, RoutineWords.checkAsk) }
        }
      }
      if let thread = view.threadId {
        WordButton("Open its chat", .ink, id: "routine.chat") { stage.talk = thread }
      }
    }
  }

  /// One of two versions, to be read and not to be changed.
  private func version(_ title: LocalizedStringKey, _ draft: RoutineDraft) -> some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      Text(title).font(Letters.second.semibold).accessibilityAddTraits(.isHeader)
      Text(verbatim: draft.plain).font(Letters.message)
        .fixedSize(horizontal: false, vertical: true)
      if let work = draft.whole(.work) {
        Text(MarkedText.attributed(work)).font(Letters.second).foregroundStyle(Tint.text2)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, Space.l).padding(.vertical, Space.card).ground(.card)
    .accessibilityElement(children: .combine)
  }
}

extension RoutineDraft {
  /// The same sentence without pills.
  var plain: String {
    sentence().map {
      switch $0 {
      case .words(let words), .pill(_, let words): words
      }
    }
    .joined(separator: " ") + "."
  }
}

/// The one main act of the page, and the way back from it.
private struct RoutineButtons: View {
  let model: RoutineModel
  let view: AutomationView

  var body: some View {
    let list = model.list
    if model.theirs != nil {
      Pill("Keep what is here", size: .large, id: "routine.keep") {
        Task { await model.keepMine() }
      }
      .disabled(!list.canAct || model.isSaving)
      SheetWord("Take the other one", .ink, id: "routine.take") { model.takeTheirs() }
    } else if model.isChanged {
      // What was refused for good is not offered once more as it is.
      if model.problem?.canTryAgain != false {
        Pill(size: .large, id: "routine.save") {
          Task { await model.save() }
        } words: {
          Text(model.problem == nil ? "Save" : "Try again")
        }
        .disabled(!model.canSave)
      }
      SheetWord("Drop the change", .ink, id: "routine.drop") { model.drop() }
        .disabled(model.isSaving)
    } else if let words = approval {
      Pill(size: .large, id: "routine.approve") {
        Task { await list.approve([view]) }
      } words: {
        Text(verbatim: words)
      }
      .disabled(!list.canAct)
      if view.canStartNow { startNow }
    } else if view.canStartNow {
      startNow
    }
  }

  private var approval: String? {
    guard view.sheet != nil else { return nil }
    switch view.state {
    case .on: return view.hasChangeWaiting ? "Approve the change" : nil
    case .needsApproval: return RoutineWords.approve
    case .off: return "Turn it on"
    case .held:
      if view.reasons.contains(where: { $0.end == .approval }) { return RoutineWords.startAgain }
      return view.hasChangeWaiting ? "Approve the change" : nil
    }
  }

  private var startNow: some View {
    SheetWord("\(RoutineWords.startNow)", .ink, id: "routine.start") {
      Task { await model.list.startNow(view) }
    }
    .disabled(!model.list.canAct || model.list.busy != nil)
  }
}

/// The sentence. A tap on a pill offers the other words for it, the whole text behind it, and saying it in words.
struct RoutineSentence: View {
  let model: RoutineModel
  let draft: RoutineDraft
  @Binding var reads: RoutinePart?
  let say: (String) -> Void

  private static let cent = Money.dollar / 100
  private static let amounts = [5, 10, 25, 50, 100, 200, 500, 1000].map { $0 * cent }
  private static let results = [1, 3, 5, 10]
  /// The week starts on Monday here, whatever the number of the day is.
  private static let days = [1, 2, 3, 4, 5, 6, 0]

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Sentence {
        ForEach(Array(draft.sentence().enumerated()), id: \.offset) { _, piece in
          switch piece {
          case .words(let words):
            Text(verbatim: words).font(Letters.lead).frame(minHeight: Size.touch)
          case .pill(let part, let words):
            InlinePill(words, id: "routine.\(part.rawValue)") { menu(part) }
          }
        }
      }
      if let clock = draft.clock {
        DatePicker("Time", selection: time(clock), displayedComponents: .hourAndMinute)
          .labelsHidden().fixedSize().frame(minHeight: Size.touch)
          .accessibilityLabel("The time at which it starts")
          .accessibilityIdentifier("routine.time")
      }
      if draft.stopsAfter == nil || draft.ends == nil {
        Menu {
          if draft.stopsAfter == nil { stops }
          if draft.ends == nil { ends }
        } label: {
          ChoiceWord("Let it end").font(Letters.act.medium).frame(minHeight: Size.touch)
        }
        .menuIndicator(.hidden).buttonStyle(.plain).accessibilityIdentifier("routine.end")
      }
    }
  }

  @ViewBuilder private func menu(_ part: RoutinePart) -> some View {
    switch part {
    case .when: if let clock = draft.clock { hours(clock) }
    case .zone: zones
    case .tells:
      if !draft.isMorningCard {
        ForEach(["push", "inbox", "log", "brief"], id: \.self) { way in
          Button(RoutineDraft.words(tells: way)) { model.draft?.set(tells: way) }
        }
      }
    case .each:
      ForEach(Self.amounts, id: \.self) { amount in
        Button(Money.words(amount)) { model.draft?.set(each: amount) }
      }
    case .daily:
      ForEach(Self.amounts.filter { $0 >= draft.each }, id: \.self) { amount in
        Button(Money.words(amount)) { model.draft?.set(daily: amount) }
      }
    case .mind:
      ForEach(["background", "primary"], id: \.self) { mind in
        Button(RoutineDraft.words(mind: mind)) { model.draft?.set(mind: mind) }
      }
    case .missed:
      ForEach(["run_once", "skip"], id: \.self) { way in
        Button(RoutineDraft.words(missed: way)) { model.draft?.set(missed: way) }
      }
    case .priority:
      ForEach(["low", "normal", "high"], id: \.self) { priority in
        Button(RoutineWords.priority(priority)) { model.draft?.set(priority: priority) }
      }
    case .stops:
      stops
      Button("Don’t stop") { model.draft?.set(stopsAfter: nil) }
    case .ends:
      ends
      Button("No end") { model.draft?.set(ends: nil) }
    case .tools:
      ForEach(draft.tools, id: \.self) { tool in
        Button("Take out \(MarkedText.legible(tool))") { model.draft?.takeOut(tool: tool) }
      }
    case .work, .check, .why, .space: EmptyView()
    }
    Divider()
    if draft.whole(part) != nil {
      Button(reads == part ? "Hide it" : "Read all of it") { reads = reads == part ? nil : part }
    }
    Button(RoutineWords.sayIt) { say("") }
  }

  @ViewBuilder private func hours(_ clock: RoutineClock) -> some View {
    ForEach([.every, .workdays] + Self.days.map { RoutineClock.Days.one($0) }, id: \.self) { days in
      Button(RoutineClock.words(days)) {
        var other = clock
        other.days = days
        model.draft?.set(clock: other)
      }
    }
  }

  @ViewBuilder private var zones: some View {
    let here = TimeZone.current.identifier
    ForEach(
      ["owner", here] + [draft.zone].compactMap(\.self).filter { $0 != here && $0 != "owner" },
      id: \.self
    ) { zone in
      Button(RoutineDraft.words(zone: zone)) { model.draft?.set(zone: zone) }
    }
  }

  private var stops: some View {
    ForEach(Self.results, id: \.self) { count in
      Button("After \(RoutineDraft.words(results: count))") {
        model.draft?.set(stopsAfter: count)
      }
    }
  }

  private var ends: some View {
    ForEach(
      [
        ("In a week", DateComponents(day: 7)), ("In a month", DateComponents(month: 1)),
        ("In three months", DateComponents(month: 3)), ("In a year", DateComponents(year: 1)),
      ],
      id: \.0
    ) { words, after in
      Button(words) {
        let end = Calendar.current.date(byAdding: after, to: model.list.now)
        model.draft?.set(ends: end?.millis)
      }
    }
  }

  private func time(_ clock: RoutineClock) -> Binding<Date> {
    let calendar = Calendar.current
    return Binding {
      calendar.date(bySettingHour: clock.hour, minute: clock.minute, second: 0, of: model.list.now)
        ?? model.list.now
    } set: { date in
      let parts = calendar.dateComponents([.hour, .minute], from: date)
      model.draft?.set(
        clock: RoutineClock(hour: parts.hour ?? 0, minute: parts.minute ?? 0, days: clock.days))
    }
  }
}
