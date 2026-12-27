import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol

/// Work that can start by itself and is ready to be switched on. Only what can work now is on it.
public enum IdeasSurface: Surface {
  public static let id = "ideas"

  /// Without a bot: those of the one that is there for everything.
  static func route(_ bot: Slug? = nil) -> SurfaceRoute {
    SurfaceRoute(surface: id, parameters: bot.map { ["bot": $0] } ?? [:])
  }

  public static func screen(
    _ parameters: [String: String], _ context: SurfaceContext
  ) -> some View {
    IdeasPage(model: IdeasModel(bot: parameters["bot"], stage: context.stage), stage: context.stage)
  }
}

struct IdeasPage: View {
  private let stage: Stage
  @State private var model: IdeasModel
  @State private var picked: IdeaEditor.Picked?
  @Environment(\.botFaces) private var faces

  init(model: IdeasModel, stage: Stage) {
    _model = State(initialValue: model)
    self.stage = stage
  }

  private var face: BotFace {
    faces.first { $0.slug == model.place?.bot } ?? .app
  }

  var body: some View {
    SidePage("\(IdeaWords.title)", id: "ideas", isList: true) {
      if let problem = model.problem {
        Hero(face, state: .asleep, title: Text("Ideas unavailable"), line: Text(verbatim: problem))
          .padding(.top, Space.xxl)
        Pill(size: .large, id: "ideas.retry") {
          Task { await model.load() }
        } words: {
          Text("Try again")
        }
      } else if !model.isLoaded {
        ComingRows("Loading ideas")
      } else if model.ideas.isEmpty {
        Hero(
          face, title: Text("No ideas yet"),
          line: Text("There’s nothing to set up for this bot right now.")
        )
        .padding(.top, Space.xxl)
      } else {
        LazyVStack(alignment: .leading, spacing: 0) {
          ForEach(model.ideas, id: \.id) { row($0) }
        }
        .padding(.bottom, Space.xxl)
      }
    }
    .refreshable { await model.load() }
    .task { await model.load() }
    // One that was signed over this page is on at once.
    .onChange(of: stage.signing == nil) { _, isOver in
      if isOver { Task { await model.load() } }
    }
    .modifier(IdeaEditor(picked: $picked, model: model, face: face))
  }

  private func row(_ idea: ReadyAutomation) -> some View {
    Button {
      picked = IdeaEditor.Picked(id: idea.id)
    } label: {
      ListRow(Text(verbatim: idea.title), line: Text(verbatim: IdeaWords.line(idea))) {
        Tile(idea.on == nil ? "lightbulb" : "checkmark")
      }
      .multilineTextAlignment(.leading)
    }
    .buttonStyle(RowStyle())
    .accessibilityElement(children: .combine).accessibilityAddTraits(.isButton)
    .accessibilityIdentifier("ideas.\(idea.id)")
  }
}

/// One idea: a sentence with two blanks, and what it costs.
struct IdeaSheet: View {
  let model: IdeasModel
  let id: Slug
  let face: BotFace
  let close: () -> Void

  /// The week starts on Monday here, whatever the number of the day is.
  private static let days = [1, 2, 3, 4, 5, 6, 0]

  var body: some View {
    if let idea = model.idea(id) {
      page(idea)
    } else {
      Hero(face, title: Text("This idea is no longer available"))
    }
  }

  private func page(_ idea: ReadyAutomation) -> some View {
    AskSheet(alignment: .leading) {
      Text(verbatim: idea.title).titleLetters().accessibilityAddTraits(.isHeader)
      Text(verbatim: idea.line).font(Letters.second).foregroundStyle(Tint.text2)
      if let place = model.place {
        let name = face.slug == place.bot ? face.name : Words.space(place.bot)
        Text(verbatim: "\(name) · \(Words.space(place.space))")
          .font(Letters.second.medium).foregroundStyle(Tint.ink)
      }
      when(idea).disabled(model.isBusy)
      if let about = idea.about { blank(idea, about).disabled(model.isBusy) }
      if let said = model.said[id] {
        Text(verbatim: said).font(Letters.message)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, Space.l).padding(.vertical, Space.card)
          .ground(.bubble)
          .accessibilityIdentifier("ideas.said")
      }
      if let refused = model.refused[id] ?? model.problem {
        Say(refused, font: Letters.second, colour: Tint.danger)
          .accessibilityIdentifier("ideas.refused")
      }
      Text(verbatim: idea.cost).font(Letters.small).foregroundStyle(Tint.text2)
    } buttons: {
      Pill(size: .large, id: "ideas.on") {
        Task { if await model.switchOn(idea) { close() } }
      } words: {
        Text(IdeaWords.on(idea))
      }
      .disabled(!canAct(idea))
      SheetWord("\(IdeaWords.tryIt)", .ink, id: "ideas.try") {
        Task { if await model.tryOut(idea) { close() } }
      }
      .disabled(!canAct(idea))
      if idea.on != nil {
        SheetWord("\(IdeaWords.off)", .danger, id: "ideas.off") {
          Task { await model.turnOff(idea) }
        }
        .disabled(model.isBusy)
      }
    }
  }

  private func canAct(_ idea: ReadyAutomation) -> Bool { !model.isBusy && model.isFilled(idea) }

  private func bound<Value>(
    _ idea: ReadyAutomation, _ part: WritableKeyPath<IdeasModel.Blanks, Value>
  ) -> Binding<Value> {
    Binding(get: { model[idea][keyPath: part] }, set: { model[idea][keyPath: part] = $0 })
  }

  private func when(_ idea: ReadyAutomation) -> some View {
    let blanks = model[idea]
    return Sentence {
      Text(verbatim: idea.when.ask).font(Letters.lead).frame(minHeight: Size.touch)
      switch idea.when.kind {
      case .choice:
        let options = idea.when.options ?? []
        InlinePill(
          options.first { $0.value == blanks.choice }?.label ?? blanks.choice, id: "ideas.choice"
        ) {
          ForEach(options, id: \.value) { option in
            Button(option.label) { model[idea].choice = option.value }
          }
        }
      case .date: picker(idea, .date)
      case .week:
        InlinePill(IdeaWords.day(blanks.day), id: "ideas.day") {
          ForEach(Self.days, id: \.self) { day in
            Button(IdeaWords.day(day)) { model[idea].day = day }
          }
        }
        picker(idea, .hourAndMinute)
      case .time, .unknown: picker(idea, .hourAndMinute)
      }
    }
  }

  private func picker(
    _ idea: ReadyAutomation, _ parts: DatePickerComponents
  ) -> some View {
    DatePicker(idea.when.ask, selection: bound(idea, \.date), displayedComponents: parts)
      .labelsHidden().fixedSize().frame(minHeight: Size.touch)
      .accessibilityIdentifier("ideas.time")
  }

  private func blank(_ idea: ReadyAutomation, _ about: ReadyAbout) -> some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      Text(verbatim: about.ask).font(Letters.lead).accessibilityHidden(true)
      let field = TextField(
        about.ask, text: bound(idea, \.about),
        prompt: Text(verbatim: about.usual ?? about.example ?? ""), axis: .vertical
      )
      .lineLimit(1...4)
      Group { if about.kind == .link { field.plainEntry() } else { field } }
        .entryLook().accessibilityIdentifier("ideas.about")
    }
  }
}
