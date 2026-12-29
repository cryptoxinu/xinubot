import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol

/// "What Atlas can do": what the owner taught a bot, and what it picked up by itself.
enum CanDoSurface: Surface {
  static let id = "can_do"

  static func open(_ bot: BotFace, task: Slug? = nil) -> ActionEffect {
    var parameters = [
      "bot": bot.slug, "name": bot.name, "shape": bot.shape.rawValue,
      "colour": bot.colour.rawValue,
    ]
    parameters["picture"] = bot.picture
    parameters["small"] = bot.small
    parameters["task"] = task
    return .open(surface: id, parameters)
  }

  static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> CanDoScreen {
    let bot = parameters["bot"] ?? ""
    return CanDoScreen(
      model: CanDoModel(bot: bot, stage: context.stage),
      bot: BotFace(
        slug: bot, name: parameters["name"] ?? Words.space(bot), shape: parameters["shape"],
        colour: parameters["colour"], picture: parameters["picture"], small: parameters["small"]),
      task: parameters["task"], stage: context.stage)
  }
}

struct CanDoScreen: View {
  @State private var model: CanDoModel
  @State private var path: [Slug]
  let bot: BotFace
  private let stage: Stage

  init(model: CanDoModel, bot: BotFace, task: Slug?, stage: Stage) {
    _model = State(initialValue: model)
    _path = State(initialValue: task.map { [$0] } ?? [])
    self.bot = bot
    self.stage = stage
  }

  var body: some View {
    NavigationStack(path: $path) {
      list
        .overlay { if model.tasks.isEmpty { empty } }
        .safeAreaBar(edge: .top, spacing: 0) {
          HeaderBar {
            close
            NamePill(bot, state: .idle, id: "can_do.bot") { stage.surface = nil }
          }
          .padding(.top, Space.l).padding(.bottom, Space.tight)
        }
        .safeAreaInset(edge: .bottom) { foot }
        .background(Tint.canvas)
        .withoutBars()
        .navigationDestination(for: Slug.self) { task in
          TaskNoteScreen(model: model, task: task, name: bot.name) {
            path = []
          } close: {
            close
          }
          .withoutBars()
        }
        .task { await model.read() }
        // Back from a note, whose changes the list has to show.
        .onChange(of: path) { _, now in if now.isEmpty { Task { await model.read() } } }
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("can_do")
  }

  private var close: some View {
    RoundButton("Close", "xmark", id: "can_do.done") { stage.surface = nil }
  }

  private var list: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 0) {
        Text(TaskWords.title(bot.name)).titleLetters().foregroundStyle(Tint.ink)
          .accessibilityAddTraits(.isHeader)
          .padding(.horizontal, Space.page).padding(.top, Space.l)
        group(TaskWords.taught, model.taught)
        group(TaskWords.pickedUp, model.pickedUp)
      }
      .padding(.bottom, Space.xl)
    }
    .swipeActionsContainer()
    .accessibilityIdentifier("can_do.list")
  }

  @ViewBuilder private func group(_ title: String, _ tasks: [TaskRow]) -> some View {
    if !tasks.isEmpty {
      GroupLabel("\(title)")
      ForEach(tasks, id: \.name) { task in
        Button {
          path = [task.name]
        } label: {
          TaskRowView(task: task)
        }
        .buttonStyle(RowStyle())
        .accessibilityIdentifier("task.\(task.name)")
        .swipeActions { remove(task).tint(Tint.danger) }
        .contextMenu { remove(task) }
      }
    }
  }

  private func remove(_ task: TaskRow) -> some View {
    Button(TaskWords.remove, systemImage: "trash", role: .destructive) {
      Task { await model.remove(task) }
    }
  }

  @ViewBuilder private var empty: some View {
    if model.isLoaded {
      Hero(bot, title: Text(TaskWords.nothing(bot.name)), line: Text(TaskWords.howTo))
    } else if let problem = model.problem {
      Hero(bot, state: .asleep, title: Text(problem))
    } else {
      ProgressView()
    }
  }

  private var foot: some View {
    StepButtons {
      if let removed = model.removed {
        FootLine(Text("\(removed.title) removed")) {
          FootButton("Undo", id: "can_do.undo") { Task { await model.undoRemoval() } }
        }
      }
      Pill(size: .large, id: "can_do.teach") {
        model.say()
      } words: {
        Text(TaskWords.teach(bot.name))
      }
    }
    .padding(.bottom, Space.s)
  }
}

/// The picture, the name, how often it was used, and what it does in one sentence.
private struct TaskRowView: View {
  let task: TaskRow

  var body: some View {
    ListRow(
      Text(MarkedText.attributed(task.title)).font(Letters.message.semibold),
      line: Text(MarkedText.attributed(task.line))
    ) {
      Tile(task.madeBy == .owner ? "list.number" : "lightbulb")
    } end: {
      Text(TaskWords.used(task.used)).font(Letters.small)
    }
    .multilineTextAlignment(.leading)
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(.isButton)
  }
}
