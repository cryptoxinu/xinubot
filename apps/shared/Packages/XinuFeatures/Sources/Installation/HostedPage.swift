import Look
import SwiftUI
import UniformTypeIdentifiers
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// Whose computer the bots are on, when it is not the owner's: how it stands there, what was done to it, the copy to take
/// along, and the way out (L70).
enum HostedSurface: Surface {
  static let id = "hosted"
  static let opensAsPage = true
  static var page: SurfaceRoute { SurfaceRoute(surface: id) }

  @ViewBuilder static func screen(_ parameters: [String: String], _ context: SurfaceContext)
    -> some View
  {
    if let workspace = context.stage.host as? Workspace {
      HostedPage(workspace: workspace, stage: context.stage)
    }
  }
}

/// The recovery key, which only the person has.
enum RecoverySurface: Surface {
  static let id = "recovery"
  static var page: SurfaceRoute { SurfaceRoute(surface: id) }

  @ViewBuilder static func screen(_ parameters: [String: String], _ context: SurfaceContext)
    -> some View
  {
    if let workspace = context.stage.host as? Workspace, let host = workspace.hostedBy {
      RecoveryPage(host: host, workspace: workspace)
    }
  }
}

struct HostedPage: View {
  let workspace: Workspace
  let stage: Stage
  @State private var answer = Reading<InstallationView>()
  @State private var copy: CopyModel
  @State private var picks = false
  @State private var leaves = false

  init(workspace: Workspace, stage: Stage) {
    self.workspace = workspace
    self.stage = stage
    _copy = State(initialValue: CopyModel(workspace))
  }

  private var host: String { answer.value?.operatorName ?? workspace.hostedBy ?? "" }
  private var isLeaving: Bool { answer.value?.retiring == true }

  var body: some View {
    SidePage("Whose computer", id: "hosted") {
      VStack(alignment: .leading, spacing: 0) {
        head
        if let view = answer.value, view.hosted {
          rows(view)
          acts(view.operatorActs)
          GroupLabel("What you signed")
          HostedNoticeText(notice: HostedNotice(host: host)).padding(.horizontal, Space.page)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    } buttons: {
      if let problem = copy.problem {
        FootLine(Text(verbatim: problem), isDanger: true, id: "hosted.copy.problem") {}
      }
      if answer.value?.hosted == true, !isLeaving {
        Pill(size: .large, id: "hosted.copy") {
          picks = true
        } words: {
          Text(HostedWords.copying(copy.step))
        }
        .disabled(copy.isBusy || !workspace.link.isLive)
        WordButton("Leave this computer", .danger, id: "hosted.leave") { leaves = true }
          .frame(minHeight: Size.touch).disabled(copy.isBusy || !workspace.link.isLive)
      }
    }
    .fileImporter(isPresented: $picks, allowedContentTypes: [.folder]) { picked in
      guard case .success(let url) = picked else { return }
      Task {
        await copy.take(into: url)
        await read()
      }
    }
    .confirmationDialog(
      "Leave this computer?", isPresented: $leaves, titleVisibility: .visible
    ) {
      if let set = copy.set {
        Button("Leave with my copy", role: .destructive) { sign(.copy, set) }
      }
      Button("Leave without a copy", role: .destructive) { sign(.discard, nil) }
    } message: {
      Text(verbatim: HostedWords.leaving(host, hasCopy: copy.set != nil))
    }
    .rereads(workspace, stage, on: workspace.news.health) { await read() }
  }

  private func read() async { await answer.read("/installation", of: workspace) }

  /// The sheet says what goes, and asks for the face.
  private func sign(_ choice: OwnerRetire.Choice, _ set: String?) {
    let body = OwnerRetire(
      expiresAt: 0, epoch: 0, deviceId: "", nonce: "", choice: choice, set: set)
    Task { await stage.perform(.sign(.owner(.retire(body))), card: nil) }
  }

  // MARK: What stands there

  @ViewBuilder private var head: some View {
    if let trouble = LinkWords(workspace) {
      Hero(.app, state: .asleep, title: Text(trouble.title), line: Text(trouble.words))
    } else if isLeaving {
      Hero(
        .app, state: .asleep, title: Text("You are leaving"),
        line: Text(
          verbatim:
            "Your bot has stopped for good. \(host) removes what is left of it there. After that you can unpair this \(Compat.deviceWord)."
        ))
    } else if let view = answer.value {
      let words = HostedWords.level(view.level, host)
      Hero(
        .app, state: view.level == .green ? .done : .waiting,
        title: Text(verbatim: "\(host) runs this computer"), line: Text(verbatim: words))
    } else {
      Hero(
        .app, state: .waiting,
        title: Text(answer.problem == nil ? "One moment" : "No answer"),
        line: Text(verbatim: answer.problem ?? "The computer says how it stands."))
    }
  }

  @ViewBuilder private func rows(_ view: InstallationView) -> some View {
    GroupLabel("What is yours")
    ListRow(
      Text("Recovery key"),
      line: view.recoveryKey == true
        ? Text("On your paper, and nowhere else")
        : Text("There is no backup until you have made it")
    ) {
      Tile("key")
    } end: {
      if !isLeaving {
        WordButton(view.recoveryKey == true ? "New key" : "Make it", .ink, id: "hosted.key") {
          Task { await stage.perform(.open(surface: RecoverySurface.id, [:]), card: nil) }
        }
      }
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("hosted.row.key")
    ListRow(
      Text("Your own copy"),
      line: Text(verbatim: HostedWords.copy(copy.step, view.carriedAt, now: workspace.now()))
    ) {
      Tile("externaldrive")
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("hosted.row.copy")
    if !isLeaving {
      ListRow(
        Text("A copy from before"),
        line: Text("It can come back here for as long as you have written nothing to this bot.")
      ) {
        Tile("arrow.uturn.backward")
      } end: {
        WordButton("Bring it", .ink, id: "hosted.back") {
          Task { await stage.perform(.open(surface: CopyBackSurface.id, [:]), card: nil) }
        }
      }
      .accessibilityElement(children: .contain).accessibilityIdentifier("hosted.row.back")
    }
    if view.push == .off {
      ListRow(
        Text("No notices"),
        line: Text("While the app is closed, this \(Compat.deviceWord) hears nothing from there.")
      ) {
        Tile("bell.slash")
      }
      .accessibilityElement(children: .contain).accessibilityIdentifier("hosted.row.push")
    }
  }

  @ViewBuilder private func acts(_ acts: [OperatorActLine]) -> some View {
    if !acts.isEmpty {
      GroupLabel("What was done to it")
      ForEach(acts.sorted { $0.n > $1.n }, id: \.n) { act in
        ListRow(
          Text(verbatim: HostedWords.act(act.kind, host)),
          line: Text(verbatim: Words.moment(Date(millis: act.askedAt), now: workspace.now()))
        ) {
          Tile("person")
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("hosted.act.\(act.n)")
      }
    }
  }
}

/// What the page says, from what the computer answered.
enum HostedWords {
  static func level(_ level: XinuProtocol.HostLevel?, _ host: String) -> String {
    switch level {
    case .green: "There is room for all of your bot’s work."
    case .amber: "The computer is busy. Your bot answers, and longer jobs wait."
    case .red: "The computer is very busy. Your bot answers, and browsing and longer jobs wait."
    case .unknown, nil: "How busy it is, nobody can say right now."
    }
  }

  static func act(_ kind: OperatorAct, _ host: String) -> String {
    switch kind {
    case .stopped: "\(host) stopped your bot"
    case .started: "\(host) started your bot"
    case .limits: "\(host) changed how much room your bot has"
    case .placed: "\(host) put another version in place"
    case .removing: "\(host) began to remove your bot"
    case .unknown: "\(host) did something that this app does not know yet"
    }
  }

  static func copy(_ step: CopyModel.Step, _ carriedAt: Millis?, now: Date) -> String {
    switch step {
    case .saving: "A last backup is being made. Leave the app open."
    case .copying(let done, let of): "\(done) of \(of) files are here. Leave the app open."
    case .kept(set: _, isOnlyHere: true):
      "Whole and checked, but on this \(Compat.deviceWord) alone. Put it in another place too."
    case .kept(set: _, isOnlyHere: false): "Whole and checked. It opens with your recovery key."
    case .idle:
      carriedAt.map { "From \(Words.moment(Date(millis: $0), now: now))" }
        ?? "None yet. You can take one at any time."
    }
  }

  static func copying(_ step: CopyModel.Step) -> LocalizedStringKey {
    switch step {
    case .saving, .copying: "One moment"
    case .idle, .kept: "Take a copy with me"
    }
  }

  static func leaving(_ host: String, hasCopy: Bool) -> String {
    let what =
      "Your bot stops for good, and \(host) removes everything of it there. Your accounts at other companies stay."
    return hasCopy
      ? what : "\(what) Take a copy first if you want to keep your chats and files."
  }
}
