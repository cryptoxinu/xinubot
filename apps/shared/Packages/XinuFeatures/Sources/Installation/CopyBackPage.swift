import Look
import SwiftUI
import UniformTypeIdentifiers
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// The copy that the person took along comes back to a new bot on the computer of somebody else (R-725).
enum CopyBackSurface: Surface {
  static let id = "copyback"
  static let opensAsPage = true
  static var page: SurfaceRoute { SurfaceRoute(surface: id) }

  @ViewBuilder static func screen(_ parameters: [String: String], _ context: SurfaceContext)
    -> some View
  {
    if let workspace = context.stage.host as? Workspace, let host = workspace.hostedBy {
      CopyBackPage(host: host, workspace: workspace, stage: context.stage)
    }
  }
}

struct CopyBackPage: View {
  let host: String
  let workspace: Workspace
  let stage: Stage
  @State private var model: CopyBackModel
  @State private var picks = false
  @State private var ends = false

  init(host: String, workspace: Workspace, stage: Stage) {
    self.host = host
    self.workspace = workspace
    self.stage = stage
    _model = State(initialValue: CopyBackModel(workspace, stage))
  }

  var body: some View {
    SidePage("Put my copy back", id: "copyback") {
      VStack(spacing: Space.xl) {
        let words = CopyBackWords.head(model.step, host, now: workspace.now())
        Hero(
          .app, state: Self.face(model.step), title: Text(verbatim: words.title),
          line: Text(verbatim: words.line)
        )
        .accessibilityIdentifier("copyback.head")
        switch model.step {
        case .key where !model.knowsKey:
          KeyLine(
            label: "Recovery key, 14 groups of four", text: $model.typed, id: "copyback.key")
        case .sending(let left, let all) where all > 0:
          ProgressBar(Double(all - left) / Double(all))
        default: EmptyView()
        }
      }
      .frame(maxWidth: Size.column).frame(maxWidth: .infinity)
      .padding(.horizontal, Space.page).padding(.top, Space.l)
    } buttons: {
      if let problem = model.problem {
        FootLine(Text(verbatim: problem), isDanger: true, id: "copyback.problem") {}
      }
      buttons
    }
    .leftOutOfCaptures()
    .fileImporter(isPresented: $picks, allowedContentTypes: [.folder]) { picked in
      guard case .success(let url) = picked else { return }
      Task { await model.pick(url) }
    }
    .confirmationDialog(
      "Not bring this copy back?", isPresented: $ends, titleVisibility: .visible
    ) {
      Button("Do not bring it back", role: .destructive) { Task { await model.close() } }
    } message: {
      Text("What has come so far is deleted there. Your own copy stays as it is.")
    }
    .rereads(workspace, stage, on: workspace.news.health) { await model.look() }
    .onChange(of: workspace.link) { model.lineChanged() }
    .onDisappear { model.leave() }
  }

  private static func face(_ step: CopyBackModel.Step) -> AvatarState {
    switch step {
    case .folder, .key, .signing, .ready: .needs
    case .looking, .sending, .placing, .unsure: .waiting
    case .used: .asleep
    }
  }

  private var isLive: Bool { workspace.link.isLive }

  @ViewBuilder private var buttons: some View {
    switch model.step {
    case .looking:
      if model.problem != nil {
        Pill("Try again", size: .large, id: "copyback.again") { Task { await model.look() } }
          .disabled(model.isBusy || !isLive)
        end
      }
    case .folder:
      Pill("Pick the folder", size: .large, id: "copyback.pick") { picks = true }
        .disabled(model.isBusy || !isLive)
      if model.isUnderWay { end }
    case .key, .signing:
      Pill("Go on", size: .large, id: "copyback.on") { Task { await model.goOn() } }
        .disabled(!model.mayGoOn || !isLive)
      WordButton("Another folder", .ink, id: "copyback.other") { picks = true }
        .frame(minHeight: Size.touch).disabled(!isLive)
    case .sending: end
    case .ready:
      Pill("Put it in place", size: .large, id: "copyback.place") { Task { await model.place() } }
        .disabled(model.isBusy || !isLive)
      end
    case .used, .placing, .unsure: EmptyView()
    }
  }
  private var end: some View {
    WordButton("Not after all", .danger, id: "copyback.end") { ends = true }
      .frame(minHeight: Size.touch).disabled(!isLive)
  }
}

/// What the page says at each step.
enum CopyBackWords {
  static func head(
    _ step: CopyBackModel.Step, _ host: String, now: Date
  ) -> (title: String, line: String) {
    switch step {
    case .looking: ("One moment", "The computer says how it stands.")
    case .used:
      (
        "This bot is in use",
        "A copy comes back only to a bot that you have written nothing to. Ask \(host) for a new one if you want your old bot back."
      )
    case .folder:
      (
        "Where is your copy?",
        "Pick the folder “\(CopyModel.folder)”, or the place where you keep it. Have your recovery key ready."
      )
    case .key(let set), .signing(let set):
      (
        "From \(Words.moment(set.at, now: now))",
        "Your recovery key opens this copy. \(host) never sees it, and the files stay sealed on their way."
      )
    case .sending(let left, let all) where all > 0:
      (
        "Your copy is on its way",
        "\(Int64(left).formatted(.byteCount(style: .file))) to go. Leave this page open. If it is cut off, it goes on from there."
      )
    case .sending:
      ("Your copy is on its way", "Leave this page open. If it is cut off, it goes on from there.")
    case .ready(lost: 0):
      (
        "All of it is there",
        "Every file was checked. Put in place, it is your bot again, with your chats and files."
      )
    case .ready(let lost):
      (
        "All of it is there",
        lost == 1
          ? "Every file was checked. One was lost before the copy was made and does not come back."
          : "Every file was checked. \(lost) were lost before the copy was made and do not come back."
      )
    case .placing:
      (
        "Your bot is coming back",
        "That can take some minutes, and the computer does not answer meanwhile. If it does not work, what is there now stays."
      )
    case .unsure:
      (
        "Not known yet, looking again",
        "The computer does not know this \(Compat.deviceWord) any more. That is so once your copy is in place, and nothing here can prove it. Ask \(host) for a new code and pair again: your bot then says itself what has come back. Have your recovery key ready."
      )
    }
  }
}
