import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol

/// What the owner can do on the page "How I do things".
enum WayAct {
  case correct(WayRow)
  case remove(WayRow)
  case bringBack(WayRow)
  case learn(WayArea, Bool)
  case startTalk
  case openTalk(ThreadId)
  case lookAtPast
  case clear
}

extension WayArea {
  var title: String {
    switch self {
    case .scheduling: "Meetings"
    case .spending: "Spending"
    case .priorities: "Whom you answer"
    case .tone: "Your drafts"
    case .asking: "What to ask you"
    case .unknown: "Other"
    }
  }
  /// While nothing is known of it.
  var teaches: String {
    switch self {
    case .scheduling: "Learned from the meetings you take, move and turn down."
    case .spending: "Learned from the prices you take and turn down."
    case .priorities: "Learned from whom you answer, and how soon."
    case .tone: "Learned from what you change in drafts."
    case .asking: "Learned from what you approve, turn down and undo."
    case .unknown: "Nothing yet."
    }
  }
}

extension WayRow {
  /// A risk that the owner knows. It is taken away and not put in other words.
  var isRisk: Bool { key.hasPrefix("risk:") }
  /// What the owner answered or put right in a chat, as it was said there.
  var isEarlier: Bool { key.hasPrefix("asked:") || key.hasPrefix("put:") }
}

/// The areas with what is known in each, and how well it works. The first talk and the look at past mail stand above.
struct WaysList: View {
  let known: WaysAnswer
  let isLive: Bool
  @Binding var opened: String?
  let act: (WayAct) async -> Void
  @State private var busy: Set<String> = []
  @State private var showsAll = false
  @State private var clears = false
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if hasStart { start.padding(.horizontal, Space.page) }
      ForEach(WayArea.known, id: \.rawValue) { area($0) }
      if !before.isEmpty { answers }
      WayFigures(figures: WayFigure.all(known.weeks))
      if !known.ways.isEmpty { clear }
    }
  }

  // MARK: What was answered before

  private static let few = 5
  private var before: [WayRow] { known.ways.filter(\.isEarlier) }

  @ViewBuilder private var answers: some View {
    GroupLabel("What you said before").padding(.top, Space.xl)
    line("Your bots go by this when the same thing comes up again.")
      .fixedSize(horizontal: false, vertical: true)
      .padding(.horizontal, Space.page).padding(.vertical, Space.xs)
    ForEach(showsAll ? before : Array(before.prefix(Self.few)), id: \.key) { row($0) }
    if before.count > Self.few, !showsAll {
      QuietAction(to: Text("Show all \(before.count)"), id: "ways.all") { showsAll = true }
        .padding(.horizontal, Space.page)
    }
  }

  private var clear: some View {
    Pill("Remove everything", .danger, size: .small, id: "ways.clear") { clears = true }
      .disabled(isBusy("clear"))
      .padding(.horizontal, Space.page).padding(.top, Space.xl)
      .confirmationDialog(
        "Remove everything?", isPresented: $clears, titleVisibility: .visible
      ) {
        Button("Remove everything", role: .destructive) { run(.clear, on: "clear") }
      } message: {
        Text(
          "Your bots forget what they learned here, what you told them and the answers they go by. This cannot be undone. They learn again from what you do next. Your switches and the figures stay."
        )
      }
  }

  // MARK: The start

  private var hasStart: Bool {
    known.talk == .new || known.talk == .open || known.past == .new || known.past == .running
  }

  private var start: some View {
    VStack(alignment: .leading, spacing: Space.l) {
      if known.talk == .new {
        offer(
          "Ten short questions",
          "About meetings, money and what you always want to be asked. Skip any, and stop when you like."
        ) {
          Pill("Start", size: .small, id: "ways.talk") { run(.startTalk, on: "talk") }
            .disabled(isBusy("talk"))
        }
      } else if known.talk == .open, let thread = known.threadId {
        offer("Ten short questions", "The next one waits in your chat.") {
          Pill("Go on", size: .small, id: "ways.talk") { run(.openTalk(thread), on: "talk") }
        }
      }
      if known.past == .new {
        offer(
          "Learn from past mail",
          "Looks at whom you answered and how soon. Nothing that was written is kept."
        ) {
          Pill("Look at it", .pale, size: .small, id: "ways.past") { run(.lookAtPast, on: "past") }
            .disabled(isBusy("past"))
        }
      } else if known.past == .running {
        offer("Learn from past mail", "Looking at it now. You can leave this page.") {}
          .accessibilityIdentifier("ways.past.running")
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(Space.l).ground(.card)
  }

  private func offer(
    _ title: LocalizedStringKey, _ line: LocalizedStringKey,
    @ViewBuilder button: () -> some View
  ) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      CardHead(Text(title), line: Text(line)).fixedSize(horizontal: false, vertical: true)
      button()
    }
  }

  // MARK: The areas

  private func area(_ area: WayArea) -> some View {
    let isOn = !known.off.contains(area)
    let ways = known.ways.filter { $0.area == area && !$0.isEarlier }
    return VStack(alignment: .leading, spacing: 0) {
      Toggle(
        isOn: Binding(get: { isOn }, set: { run(.learn(area, $0), on: area.rawValue) })
      ) {
        VStack(alignment: .leading, spacing: Space.hair) {
          Text(verbatim: area.title).font(Letters.message.semibold).foregroundStyle(Tint.ink)
          if !isOn {
            line(
              ways.isEmpty
                ? "Off. Nothing is learned or used here."
                : "Off. Only what stands here still counts.")
          } else if ways.isEmpty {
            line(area.teaches)
          }
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      .toggleStyle(.switch)
      .disabled(isBusy(area.rawValue))
      .accessibilityHint("Learns from what you do")
      .accessibilityIdentifier("ways.area.\(area.rawValue)")
      .padding(.horizontal, Space.page).padding(.top, Space.xl).padding(.bottom, Space.xs)
      ForEach(ways.filter { !$0.removed } + ways.filter(\.removed), id: \.key) { row($0) }
    }
  }

  private func line(_ words: String) -> some View {
    Text(verbatim: words).font(Letters.small).foregroundStyle(Tint.text2)
  }

  private func row(_ way: WayRow) -> some View {
    WayLine(way: way, isOpen: opened == way.key, isIdle: !isBusy(way.key)) {
      withAnimation(Motion.unless(reduceMotion, Motion.settle)) {
        opened = opened == way.key ? nil : way.key
      }
    } act: {
      run($0, on: way.key)
    }
  }

  private func isBusy(_ what: String) -> Bool { !isLive || busy.contains(what) }

  private func run(_ what: WayAct, on key: String) {
    guard busy.insert(key).inserted else { return }
    Task {
      await act(what)
      busy.remove(key)
    }
  }
}

/// One way in which the owner decides. A tap opens what can be done with it, in its place.
struct WayLine: View {
  let way: WayRow
  let isOpen: Bool
  let isIdle: Bool
  let open: () -> Void
  let act: (WayAct) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Button(action: open) {
        VStack(alignment: .leading, spacing: Space.hair) {
          Text(verbatim: way.text).exactly().font(Letters.message)
            .foregroundStyle(way.removed ? Tint.text2 : Tint.ink)
          Text(verbatim: Self.line(way)).exactly().font(Letters.small).foregroundStyle(Tint.text2)
        }
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      .buttonStyle(RowStyle())
      .accessibilityElement(children: .combine)
      .accessibilityHint(isOpen ? "Closes it" : "Shows what you can do with it")
      .accessibilityIdentifier("ways.way")
      if way.removed {
        QuietAction(.bringBack, id: "ways.bring_back") { act(.bringBack(way)) }.disabled(!isIdle)
      } else if isOpen {
        if let hint = way.hint {
          Text(verbatim: hint).font(Letters.small).foregroundStyle(Tint.text2)
            .fixedSize(horizontal: false, vertical: true)
        }
        Abreast(alignment: .center, spacing: Space.s) {
          if !way.isRisk, !way.isEarlier {
            Pill("Correct", symbol: "pencil", size: .small, id: "ways.correct") {
              act(.correct(way))
            }
          }
          Pill("Remove", .pale, size: .small, id: "ways.remove") { act(.remove(way)) }
          Spacer(minLength: 0)
        }
        .disabled(!isIdle)
      }
    }
    .padding(.horizontal, isOpen ? Space.m : Space.page).padding(.vertical, Space.ten)
    .background { if isOpen { Color.clear.ground(.marked) } }
    .padding(.horizontal, isOpen ? Space.s : 0)
    .accessibilityElement(children: .contain)
  }

  /// What it rests on, and that it is not certain where it is not.
  nonisolated static func line(_ way: WayRow) -> String {
    if way.removed { return "Removed. No bot goes by it." }
    let rests = way.evidence.prefix(1).uppercased() + way.evidence.dropFirst()
    return way.sure == .likely ? "Not certain yet. \(rests)." : "\(rests)."
  }
}

/// How well it works, week by week.
struct WayFigures: View {
  let figures: [WayFigure]

  var body: some View {
    GroupLabel("How well it works").padding(.top, Space.l)
    VStack(alignment: .leading, spacing: Space.xl) {
      if figures.allSatisfy(\.isEmpty) {
        Text("The first figures come with your first drafts, suggestions and questions.")
          .font(Letters.small).foregroundStyle(Tint.text2)
      } else {
        ForEach(figures.filter { !$0.isEmpty }) { figure in
          VStack(alignment: .leading, spacing: Space.s) {
            CardHead(Text(verbatim: figure.title), line: Text(verbatim: figure.line))
              .fixedSize(horizontal: false, vertical: true)
            DayBars(days(figure), most: 1)
          }
          .accessibilityElement(children: .contain)
          .accessibilityIdentifier("ways.figure.\(figure.id)")
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, Space.page).padding(.top, Space.xs)
  }

  private func days(_ figure: WayFigure) -> [DayBars.Day] {
    figure.weeks.map { week in
      let from = Date(millis: week.from)
      return DayBars.Day(
        id: "\(week.from)", letter: from.formatted(.dateTime.day()),
        name: "Week of \(from.formatted(.dateTime.day().month(.wide)))", value: week.share,
        words: figure.words(week))
    }
  }
}
