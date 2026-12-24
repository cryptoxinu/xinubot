import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol

/// "What Atlas can do": what the owner taught a bot, and what it picked up by itself.
enum CanDoSurface: Surface {
  static let id = "can_do"

  static func open(_ bot: BotFace, task: Slug? = nil) -> ActionEffect {
    var parameters = ["bot": bot.slug, "name": bot.name]
    parameters["task"] = task
    return .open(surface: id, parameters)
  }

  static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> some View {
    let bot = parameters["bot"] ?? ""
    return CanDoScreen(
      model: CanDoModel(bot: bot, stage: context.stage),
      name: parameters["name"] ?? Words.space(bot), task: parameters["task"], stage: context.stage)
  }
}

struct CanDoScreen: View {
  @State private var model: CanDoModel
  @State private var path: [Slug]
  private let name: String
  private let stage: Stage

  init(model: CanDoModel, name: String, task: Slug?, stage: Stage) {
    _model = State(initialValue: model)
    _path = State(initialValue: task.map { [$0] } ?? [])
    self.name = name
    self.stage = stage
  }

  var body: some View {
    NavigationStack(path: $path) {
      list
        .overlay { if model.tasks.isEmpty { empty } }
        .safeAreaInset(edge: .bottom) { foot }
        .background(Tint.canvas)
        .navigationTitle(TaskWords.title(name))
        .toolbar { done }
        .navigationDestination(for: Slug.self) { task in
          TaskNoteScreen(model: model, task: task, name: name).toolbar { done }
        }
        .task { await model.read() }
        // Back from a note, whose changes the list has to show.
        .onChange(of: path) { _, now in if now.isEmpty { Task { await model.read() } } }
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("can_do")
  }

  private var list: some View {
    List {
      group(TaskWords.taught, model.taught)
      group(TaskWords.pickedUp, model.pickedUp)
    }
    .listStyle(.plain)
    .accessibilityIdentifier("can_do.list")
  }

  @ViewBuilder private func group(_ title: String, _ tasks: [TaskRow]) -> some View {
    if !tasks.isEmpty {
      Section(title) {
        ForEach(tasks, id: \.name) { task in
          Button {
            path = [task.name]
          } label: {
            TaskRowView(task: task)
          }
          .buttonStyle(.plain)
          .accessibilityIdentifier("task.\(task.name)")
          .swipeActions { remove(task) }
          .contextMenu { remove(task) }
        }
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
      ContentUnavailableView(
        TaskWords.nothing(name), systemImage: "text.bubble", description: Text(TaskWords.howTo))
    } else if let problem = model.problem {
      ContentUnavailableView(problem, systemImage: "wifi.slash")
    } else {
      ProgressView()
    }
  }

  private var foot: some View {
    VStack(spacing: Space.s) {
      if let removed = model.removed {
        HStack(spacing: Space.xs) {
          Text("\(removed.title) removed").foregroundStyle(Tint.quiet)
          QuietButton("Undo", .line, id: "can_do.undo") { Task { await model.undoRemoval() } }
        }
        .font(Letters.note)
      }
      MainButton(.page, id: "can_do.teach") {
        model.say()
      } words: {
        Text(TaskWords.teach(name))
      }
    }
    .padding(.horizontal, Space.xl).padding(.vertical, Space.m)
    .frame(maxWidth: Size.reading)
  }

  private var done: some ToolbarContent {
    ToolbarItem(placement: .confirmationAction) {
      Button("Done") { stage.surface = nil }.accessibilityIdentifier("can_do.done")
    }
  }
}

/// The picture, the name, how often it was used, and what it does in one sentence.
private struct TaskRowView: View {
  let task: TaskRow
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    HStack(alignment: .top, spacing: Space.m) {
      Tile(symbol: task.madeBy == .owner ? "list.number" : "lightbulb")
      VStack(alignment: .leading, spacing: Space.hair) {
        if typeSize.isAccessibilitySize {
          name
          used
        } else {
          HStack(alignment: .firstTextBaseline, spacing: Space.s) {
            name
            Spacer(minLength: 0)
            used
          }
        }
        Text(MarkedText.attributed(task.line)).font(Letters.text).foregroundStyle(Tint.quiet)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
    .frame(minHeight: Size.touch)
    .contentShape(.rect)
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(.isButton)
  }

  private var name: some View { Text(MarkedText.attributed(task.title)).font(Letters.strong) }
  private var used: some View {
    Text(TaskWords.used(task.used)).font(Letters.label).foregroundStyle(Tint.quiet)
  }
}

/// A small picture at the start of a row.
struct Tile: View {
  let symbol: String

  var body: some View {
    Image(systemName: symbol).font(Letters.symbol).foregroundStyle(Tint.accent)
      .frame(width: Size.touch, height: Size.touch)
      .ground(.well)
      .accessibilityHidden(true)
  }
}
