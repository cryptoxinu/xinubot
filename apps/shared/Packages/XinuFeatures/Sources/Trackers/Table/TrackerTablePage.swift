import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// All rows of a tracker. What is shown of them is said in one sentence, and works without a connection.
struct TrackerPageView: View {
  @Bindable var model: TrackerModel
  let stage: Stage
  @FocusState private var typing: Bool

  var body: some View {
    SidePage("\(Words.space(model.slug))", id: TrackerSurface.id, isList: true) {
      if let copy = model.copy {
        VStack(alignment: .leading, spacing: Space.l) {
          TrackerStanding(model: model).padding(.horizontal, Space.page)
          if copy.rows.isEmpty {
            empty
          } else if let shown = model.shown {
            rows(copy, shown)
          } else {
            ComingRows("Putting the rows in order")
          }
        }
        .padding(.top, Space.s)
      } else if model.isGone {
        empty
      } else if !model.host.link.isLive {
        TrackerAway()
      } else if let problem = model.problem {
        TrackerProblem(words: problem) { Task { await model.load() } }
      } else {
        ComingRows("Reading the rows")
      }
    } tools: {
      RoundButton("Read again", "arrow.clockwise", id: "tracker.refresh") {
        Task { await model.load() }
      }
      .disabled(!model.host.link.isLive || model.isReading)
    }
    .modifier(ReadsTracker(model: model, stage: stage))
  }

  private var empty: some View {
    Hero(.app, title: Text("Nothing here yet"), line: Text("Rows show up as your bots add them."))
      .padding(.top, Space.xl).accessibilityIdentifier("tracker.empty")
  }

  @ViewBuilder private func rows(_ copy: TrackerCopy, _ shown: TrackerShown) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      TrackerSentence(choice: $model.choice, copy: copy, shown: shown)
        .padding(.horizontal, Space.page)
      SearchField(
        text: $model.choice.words, isTyping: $typing, in: .page, id: "tracker.search",
        label: "Search these rows"
      )
      .padding(.horizontal, Space.l)
    }
    if model.isFigures {
      QuietAction(to: Text("Figures that wait for you"), id: "tracker.figures") {
        go(.open(surface: MetricApprovalSurface.id, [:]))
      }
      .padding(.horizontal, Space.page)
    }
    if shown.count == 0 {
      VStack(spacing: Space.l) {
        Hero(.app, title: Text("Nothing matches"), line: Text("No row says that."))
        QuietAction(.reset, words: "Show all rows", id: "tracker.reset") {
          model.choice = TrackerChoice(sort: model.choice.sort)
        }
      }
      .frame(maxWidth: .infinity).padding(.top, Space.xl)
    } else if let view = shown.view {
      KitRows(view) { row in
        go(TrackerRowSurface.open(row, in: model))
      }
      .padding(.horizontal, Space.page)
    }
    VStack(alignment: .leading, spacing: Space.s) {
      if shown.count > shown.drawn {
        QuietAction(to: Text("More rows"), id: "tracker.more") { model.showMore() }
      }
      if copy.unread > 0 {
        Text("\(copy.unread) more rows are only on your Mac.")
          .font(Letters.second).foregroundStyle(Tint.text2)
          .accessibilityIdentifier("tracker.unread")
      }
    }
    .padding(.horizontal, Space.page)
  }

  private func go(_ effect: ActionEffect) {
    Task { await stage.perform(effect, card: nil) }
  }
}

/// "Show all rows of every kind in the usual order": each part of it offers the others.
private struct TrackerSentence: View {
  @Binding var choice: TrackerChoice
  let copy: TrackerCopy
  let shown: TrackerShown

  var body: some View {
    Sentence {
      Text("Show")
      InlinePill(view, id: "tracker.view") {
        Button("all rows") { choice.view = nil }
        ForEach(copy.views.keys.sorted(), id: \.self) { name in
          Button(TrackerWords.view(name)) { choice.view = name }
        }
      }
      if !shown.kinds.isEmpty || shown.hasOutside {
        InlinePill(only, id: "tracker.only") {
          Button("of every kind") { choice.only = nil }
          if shown.hasOutside {
            Button("that came from outside") { choice.only = .fromOutside }
          }
          ForEach(shown.kinds) { kind in
            Menu(TrackerWords.field(kind.field.name)) {
              ForEach(kind.values, id: \.self) { value in
                Button(said(value, kind.field)) {
                  choice.only = .value(field: kind.field.name, value)
                }
              }
            }
          }
        }
      }
      InlinePill(order, id: "tracker.sort") {
        Button("in the usual order") { choice.sort = nil }
        ForEach(copy.head.fields, id: \.name) { field in
          Menu(TrackerWords.field(field.name)) {
            ForEach([false, true], id: \.self) { isDown in
              Button(TrackerWords.direction(field.type, isDown: isDown)) {
                choice.sort = TrackerChoice.Sort(field: field.name, isDown: isDown)
              }
            }
          }
        }
      }
    }
    .font(Letters.lead).foregroundStyle(Tint.ink)
    .accessibilityElement(children: .contain)
  }

  private var view: String { choice.view.map(TrackerWords.view) ?? String(localized: "all rows") }

  private var only: String {
    switch choice.only {
    case nil: return String(localized: "of every kind")
    case .fromOutside: return String(localized: "that came from outside")
    case .value(field: let name, let value):
      guard let field = copy.field(name) else { return String(localized: "of every kind") }
      return String(localized: "where \(TrackerWords.field(name)) is \(said(value, field))")
    }
  }

  private var order: String {
    guard let sort = choice.sort, let field = copy.field(sort.field) else {
      return String(localized: "in the usual order")
    }
    return String(localized: "by \(TrackerWords.sort(field, isDown: sort.isDown))")
  }

  private func said(_ value: String?, _ field: TrackerField) -> String {
    value.flatMap { TrackerWords.value(.string($0), field) } ?? String(localized: "empty")
  }
}
