import Foundation
import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// What the Mac needs to be left alone, and the way to a restart of it (L85b). The app changes no setting of the Mac.
public enum HostSurface: Surface {
  public static let id = "host"
  public static let opensAsPage = true

  static var page: SurfaceRoute { SurfaceRoute(surface: id) }
  /// `backAt`: the time that the owner named in the talk.
  static func restart(backAt: Millis?) -> SurfaceRoute {
    SurfaceRoute(surface: id, parameters: backAt.map { [back: String($0)] } ?? [:])
  }
  private static let back = "back"

  @ViewBuilder public static func screen(
    _ parameters: [String: String], _ context: SurfaceContext
  ) -> some View {
    if let workspace = context.stage.host as? Workspace {
      HostPage(
        workspace: workspace, stage: context.stage, named: parameters[back].flatMap(Millis.init))
    }
  }
}

/// How long the Mac may be away.
enum TimeAway: Hashable {
  /// The time that the owner said in the talk.
  case until(Millis)
  case minutes(Int)

  /// What there is to choose from. A time that is over, or further ahead than the Mac takes, is not among them.
  static func all(_ restart: HostRestartView, named: Millis?, now: Date) -> [TimeAway] {
    let most = restart.mostMinutes
    let spans = Set([restart.suggestedMinutes, 30, 60, most]).filter { (1...max(1, most)) ~= $0 }
    let until = named.flatMap { at in
      (now.millis + 1...now.millis + max(1, most) * minute) ~= at ? TimeAway.until(at) : nil
    }
    return [until].compactMap { $0 } + spans.sorted().map(TimeAway.minutes)
  }

  func backAt(now: Date) -> Millis {
    switch self {
    case .until(let at): at
    case .minutes(let count): now.millis + count * Self.minute
    }
  }

  func title(now: Date) -> String {
    switch self {
    case .until(let at): "Until \(Words.moment(Date(millis: at), now: now))"
    case .minutes(let count):
      Duration.seconds(count * 60).formatted(.units(allowed: [.hours, .minutes], width: .wide))
    }
  }

  private static let minute = 60_000
}

struct HostPage: View {
  let workspace: Workspace
  let stage: Stage
  let named: Millis?
  @State private var host = Reading<HostAnswer>()
  @State private var picked: TimeAway?
  @State private var isBusy = false

  var body: some View {
    let trouble = LinkWords(workspace)
    SidePage("Leave your Mac alone", id: "host") {
      VStack(alignment: .leading, spacing: 0) {
        head(trouble)
        if let answer = host.value {
          GroupLabel("What it needs")
          ForEach(answer.rows, id: \.id) { row($0) }
          restart(answer.restart)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    } buttons: {
      if let restart = host.value?.restart, trouble == nil {
        if [.stopping, .ready].contains(restart.state) {
          Pill("Do not restart it", .pale, size: .large, id: "host.goon") {
            Task { await stage.perform(.sign(.owner(OwnerAsk.noRestart)), card: nil) }
          }
        } else if let chosen = choice(restart) {
          Pill("Stop everything for a restart", size: .large, id: "host.restart") { sign(chosen) }
        }
      }
    }
    .rereads(workspace, stage, on: workspace.news.health) { await read() }
  }

  private func read() async { await host.read("/host", of: workspace) }

  @ViewBuilder private func head(_ trouble: LinkWords?) -> some View {
    if let trouble {
      Hero(.app, state: .asleep, title: Text(trouble.title), line: Text(trouble.words))
    } else if let answer = host.value {
      Hero(
        .app, state: Self.look(answer), title: Text("Can it be left alone?"),
        // The rows below say the rest of the answer.
        line: Text(verbatim: answer.ready.split(separator: "\n").first.map(String.init) ?? ""))
    } else {
      Hero(
        .app, state: .waiting, title: Text(host.problem == nil ? "One moment" : "No answer"),
        line: Text(verbatim: host.problem ?? "Your Mac says how it is."))
    }
  }

  /// It looks done only when every row is known and right, or was left so by the owner.
  static func look(_ answer: HostAnswer) -> AvatarState {
    if answer.next != nil { return .needs }
    let isKnown =
      !answer.rows.isEmpty && answer.rows.allSatisfy { [.right, .wrong].contains($0.state) }
    return isKnown ? .done : .waiting
  }

  // MARK: What it needs

  private func row(_ row: HostRow) -> some View {
    ListRow(Text(verbatim: row.title), line: Text(verbatim: row.detail)) {
      Tile(Self.symbol(row))
    } end: {
      if case .unknown = row.state {
        Text("Not known")
      } else if row.isChosen {
        Text("Your choice")
      } else if row.state == .wrong {
        WordButton("Leave it", .ink, id: "host.leave.\(row.id)") { leave(row) }.disabled(isBusy)
      }
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("host.row.\(row.id)")
  }

  static func symbol(_ row: HostRow) -> String {
    switch row.state {
    case .right: "checkmark"
    case .wrong: row.isChosen ? "minus" : "exclamationmark.triangle"
    case .unknown: "questionmark"
    }
  }

  /// The owner wants it this way, so it is no fault any more.
  private func leave(_ row: HostRow) {
    isBusy = true
    Task {
      do {
        _ = try await workspace.now(
          Mutation(kind: .other, route: "POST /host/readiness/\(row.id)/leave"))
        await read()
      } catch { stage.problem = Words.problem(error) }
      isBusy = false
    }
  }

  // MARK: A restart

  @ViewBuilder private func restart(_ restart: HostRestartView) -> some View {
    switch restart.state {
    case .none, .unknown:
      GroupLabel("Restart it")
      words(
        "Everything stops first, so that nothing is lost on the way. Then somebody restarts the Mac there. How long may it be away?"
      )
      ForEach(choices(restart), id: \.self) { one in
        AnswerRow(
          Text(verbatim: one.title(now: workspace.now())), isPicked: one == choice(restart),
          id: "host.away.\(one.title(now: workspace.now()))"
        ) { picked = one }
      }
      .padding(.horizontal, Space.page)
    case .stopping:
      GroupLabel("Restart it")
      words("Everything is coming to a stop. Do not restart the Mac yet.")
    case .ready:
      GroupLabel("Now restart it")
      if let back = restart.expectedBackAt {
        words(
          "Everything has stopped. The Mac is expected back about \(Words.moment(Date(millis: back), now: workspace.now()))."
        )
      }
      ForEach(Array(restart.steps.enumerated()), id: \.offset) { index, step in
        StepRow(Text(verbatim: "\(index + 1). \(step)"), .toCome, bot: .app)
          .padding(.horizontal, Space.page).padding(.vertical, Space.tight)
      }
    }
  }

  private func words(_ text: LocalizedStringKey) -> some View {
    Text(text).font(Letters.second).foregroundStyle(Tint.text2)
      .fixedSize(horizontal: false, vertical: true)
      .padding(.horizontal, Space.page).padding(.bottom, Space.s)
  }

  private func choices(_ restart: HostRestartView) -> [TimeAway] {
    TimeAway.all(restart, named: named, now: workspace.now())
  }
  /// The time that was named, or else the one that the Mac suggests.
  private func choice(_ restart: HostRestartView) -> TimeAway? {
    let all = choices(restart)
    return [picked, named.map(TimeAway.until), .minutes(restart.suggestedMinutes)]
      .compactMap { $0 }.first(where: all.contains) ?? all.first
  }

  /// The sheet says what stops and asks for the face. Nothing is stopped before that.
  private func sign(_ choice: TimeAway) {
    let body = OwnerRestart(
      expiresAt: 0, epoch: 0, deviceId: "", nonce: "",
      expectedBackAt: choice.backAt(now: workspace.now()))
    Task { await stage.perform(.sign(.owner(.restart(body))), card: nil) }
  }
}
