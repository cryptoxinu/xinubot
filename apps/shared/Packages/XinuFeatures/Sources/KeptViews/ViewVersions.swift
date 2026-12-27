import Look
import Observation
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol

/// The earlier versions of a kept view, each with the way back to it.
enum ViewVersionsSurface: Surface {
  static let id = "view_versions"

  static func route(_ view: KeptView, bot: BotFace) -> SurfaceRoute {
    SurfaceRoute(
      surface: id, parameters: ["view": view.id, "name": view.name, "bot": bot.name])
  }

  static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> some View {
    ViewVersionsScreen(
      model: ViewVersionsModel(parameters["view"] ?? "", stage: context.stage),
      name: parameters["name"] ?? "", bot: parameters["bot"] ?? "", stage: context.stage)
  }
}

@MainActor @Observable
final class ViewVersionsModel {
  private(set) var answer: ViewRevisionsAnswer?
  private(set) var problem: String?
  @ObservationIgnored let id: ViewId
  @ObservationIgnored private let stage: Stage

  init(_ id: ViewId, stage: Stage) { (self.id, self.stage) = (id, stage) }

  func read() async {
    do {
      let data = try await stage.host.read("/views/\(id)/revs")
      answer = try JSONDecoder().decode(ViewRevisionsAnswer.self, from: data)
      problem = nil
    } catch is CancellationError {} catch { problem = Words.problem(error) }
  }
}

struct ViewVersionsScreen: View {
  @State var model: ViewVersionsModel
  let name: String
  let bot: String
  let stage: Stage
  @Environment(KeptViewsModel.self) private var kept: KeptViewsModel?

  var body: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 0) {
        VStack(alignment: .leading, spacing: Space.xs) {
          Text(verbatim: name).titleLetters().foregroundStyle(Tint.ink)
            .accessibilityAddTraits(.isHeader)
          Text(verbatim: KeptViewWords.versionsNote).font(Letters.second)
            .foregroundStyle(Tint.text2).fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, Space.page).padding(.vertical, Space.l)
        if let answer = model.answer {
          ForEach(answer.revisions, id: \.rev) { row($0, now: answer.rev) }
        } else if let problem = model.problem {
          Text(verbatim: problem).font(Letters.message).foregroundStyle(Tint.text2)
            .padding(.horizontal, Space.page)
        } else {
          ProgressView().frame(maxWidth: .infinity)
        }
      }
      .padding(.bottom, Space.xl)
    }
    .safeAreaBar(edge: .top, spacing: 0) {
      HeaderBar {
        TitlePill("Earlier versions")
      } trailing: {
        RoundButton("Close", "xmark", id: "view_versions.close") { stage.surface = nil }
      }
      .padding(.top, Space.l).padding(.bottom, Space.tight)
    }
    .background(Tint.canvas)
    .task { await model.read() }
    .accessibilityElement(children: .contain).accessibilityIdentifier("view_versions")
  }

  private func row(_ revision: ViewRevision, now: Int) -> some View {
    let when = Words.moment(Date(millis: revision.at), now: .now)
    let by = KeptViewWords.by(revision.by, bot: bot)
    let line = revision.line.isEmpty ? KeptViewWords.firstVersion : revision.line
    return ListRow(
      Text(verbatim: KeptViewWords.version(revision.rev)),
      line: Text(
        verbatim: [line, [by, when].compactMap(\.self).joined(separator: ", ")]
          .joined(separator: "\n"))
    ) {
      EmptyView()
    } end: {
      if revision.rev == now {
        Text("Stands now")
      } else if let kept {
        QuietAction(.bringBack, id: "version.\(revision.rev)") {
          Task {
            // The page under this sheet shows it, and says how to take it back.
            if await kept.bringBack(model.id, rev: revision.rev, from: now) { stage.surface = nil }
          }
        }
        .disabled(kept.busy.contains(model.id))
      }
    }
    .accessibilityElement(children: .contain)
  }
}
