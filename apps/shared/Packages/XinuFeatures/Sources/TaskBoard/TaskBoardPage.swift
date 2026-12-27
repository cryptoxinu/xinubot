import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// The tasks that bots gave to each other, by how far they are.
enum TaskBoardSurface: Surface {
  static let id = "task_board"
  static let opensAsPage = true

  /// Without a bot: those of all of them.
  static func route(_ bot: Slug? = nil) -> SurfaceRoute {
    SurfaceRoute(surface: id, parameters: bot.map { ["bot": $0] } ?? [:])
  }

  static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> some View {
    TaskBoardPage(TaskBoardModel(bot: parameters["bot"], stage: context.stage))
  }
}

struct TaskBoardPage: View {
  @State private var model: TaskBoardModel
  @State private var stops: TaskRecord?
  @Environment(\.botFaces) private var faces

  init(_ model: TaskBoardModel) { _model = State(initialValue: model) }

  private var face: BotFace { faces.first { $0.slug == model.bot } ?? .app }

  private struct News: Equatable {
    let tasks: Int
    let line: LineNews
  }
  private var news: News {
    let library = (model.stage.host as? Workspace)?.news.library
    let tasks =
      model.bot.map { library?.tasksByBot[$0] ?? 0 }
      ?? library?.tasksBySpace.values.reduce(0, +) ?? 0
    return News(tasks: tasks, line: LineNews(model.stage.host))
  }

  var body: some View {
    SidePage("\(TaskBoardWords.title)", id: "tasks.board", isList: true) {
      if model.isLoaded {
        OutOfReach(
          host: model.stage.host, age: model.age, problem: model.problem, now: model.now)
        if model.groups.isEmpty {
          Hero(
            face, title: Text("No bot works for another now"),
            line: Text("When one hands something on, you see it here.")
          )
          .padding(.top, Space.xxl)
        } else {
          list
        }
      } else if let problem = model.problem {
        Hero(face, state: .asleep, title: Text("Tasks unavailable"), line: Text(address: problem))
          .padding(.top, Space.xxl)
        Pill("Try again", size: .large, id: "tasks.retry") { Task { await model.load() } }
          .padding(.top, Space.xl)
      } else {
        ComingRows("Loading tasks")
      }
    }
    .refreshable { await model.load() }
    .task(id: news) { await model.load() }
    .task(id: model.isAtWork) {
      guard model.isAtWork, let news = (model.stage.host as? Workspace)?.news else { return }
      await model.followSpending { news.spending }
    }
    // The question has the words of the task in it.
    .onChange(of: news.line.purges) { stops = nil }
    .onChange(of: news.line.isUnsure) { stops = nil }
    .confirmationDialog(
      TaskBoardWords.stopQuestion,
      isPresented: Binding(get: { stops != nil }, set: { if !$0 { stops = nil } }),
      titleVisibility: .visible, presenting: stops
    ) { task in
      Button("Stop", role: .destructive) { Task { await model.stop(task) } }
      Button("Let it go on", role: .cancel) {}
    } message: { task in
      Text(verbatim: "\(MarkedText.legible(task.title))\n\(TaskBoardWords.stopLine)")
    }
  }

  private var list: some View {
    LazyVStack(alignment: .leading, spacing: 0) {
      ForEach(model.groups, id: \.state) { group in
        GroupLabel("\(TaskBoardWords.state(group.state))")
        ForEach(group.tasks, id: \.id) { row($0) }
        if group.hasEarlier {
          WordButton("Earlier", .ink, id: "tasks.earlier.\(group.state.rawValue)") {
            Task { await model.earlier(group.state) }
          }
          .disabled(model.isReadingEarlier || model.age.isCopy || !model.stage.host.link.isLive)
          .frame(minHeight: Size.touch).padding(.horizontal, Space.page)
        }
      }
    }
    .padding(.bottom, Space.xxl)
  }

  private func name(_ bot: Slug) -> String {
    faces.first { $0.slug == bot }?.name ?? Words.space(bot)
  }

  private func row(_ task: TaskRecord) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      Button {
        model.open(task)
      } label: {
        ListRow(
          Text(MarkedText.attributed(task.title)),
          line: Text(verbatim: TaskBoardWords.way(task, name: name))
        ) {
          if let bot = task.toBot ?? task.fromBot {
            Avatar(
              faces.first { $0.slug == bot } ?? BotFace(slug: bot, name: Words.space(bot)),
              state: task.state == .claimed ? .working : .idle, size: Size.Avatar.list)
          } else {
            Tile("checklist")
          }
        }
        .multilineTextAlignment(.leading)
      }
      .buttonStyle(RowStyle()).disabled(task.threadId == nil)
      .accessibilityElement(children: .combine)
      .accessibilityHint(task.threadId == nil ? "" : "Opens the chat")
      .accessibilityIdentifier("tasks.row.\(task.id)")
      Abreast(alignment: .firstTextBaseline, spacing: Space.s) {
        Text(verbatim: facts(task)).font(Letters.small).foregroundStyle(Tint.text2)
          .fixedSize(horizontal: false, vertical: true)
          .frame(maxWidth: .infinity, alignment: .leading)
        if task.canBeStopped {
          WordButton("Stop", .danger, id: "tasks.stop.\(task.id)") { stops = task }
            .disabled(!model.canStop).frame(minHeight: Size.target)
            .accessibilityLabel("Stop \(MarkedText.legible(task.title))")
        }
      }
      .padding(.horizontal, Space.page)
      if let refused = model.refused[task.id] {
        Text(address: refused).font(Letters.second).foregroundStyle(Tint.danger)
          .padding(.horizontal, Space.page).accessibilityIdentifier("tasks.refused")
      }
    }
    .accessibilityElement(children: .contain)
  }

  private func facts(_ task: TaskRecord) -> String {
    [
      TaskBoardWords.lease(task, now: model.now) ?? TaskBoardWords.given(task, now: model.now),
      TaskBoardWords.cost(task),
    ]
    .compactMap(\.self).joined(separator: " · ")
  }
}
