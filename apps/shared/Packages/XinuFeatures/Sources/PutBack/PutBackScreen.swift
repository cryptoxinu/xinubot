import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// "Your Mac is back from a backup": of when it is, what is gone since, and what waits for the owner (rule 41 of L34).
/// It opens by itself on every device that connects while nobody has read it, and when a resume is refused for that.
enum PutBackSurface: Surface {
  nonisolated static let id = "put_back"

  static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> some View {
    PutBackScreen(model: PutBackModel(stage: context.stage), stage: context.stage)
  }

  /// Nothing is shown over what the owner has open already. A resume before it was read brings them here. An answer that
  /// is lost on the way is asked for again, as nothing else tells this device that the Mac came back from a backup.
  @MainActor static func openIfUnread(
    _ stage: Stage, waits: [Duration] = [.seconds(2), .seconds(10), .seconds(60)]
  ) async {
    var waits = waits[...]
    while stage.host.link.isLive {
      do {
        guard let restore = try await stage.host.restore(), !restore.seen,
          stage.surface == nil, stage.signing == nil
        else { return }
        return open(stage)
      } catch {
        guard let wait = waits.popFirst(), (try? await Task.sleep(for: wait)) != nil else { return }
      }
    }
  }

  @MainActor static func open(_ stage: Stage) { stage.surface = SurfaceRoute(surface: id) }
}

struct PutBackScreen: View {
  @State private var model: PutBackModel
  private let stage: Stage
  @Environment(\.dismiss) private var dismiss
  @Environment(\.isPresented) private var isPresented
  /// There when this is a page in the window of the Mac, which has its own way back.
  @Environment(Desk.self) private var desk: Desk?
  @Environment(\.dynamicTypeSize) private var textSize

  init(model: PutBackModel, stage: Stage) {
    _model = State(initialValue: model)
    self.stage = stage
  }

  var body: some View {
    ScrollView {
      if let restore = model.restore {
        PutBackPage(restore: restore, lost: model.lost, unchecked: model.unchecked)
      }
      if textSize.isAccessibilitySize { foot.padding(.bottom, Space.xl) }
    }
    .overlay { if model.restore == nil { empty } }
    .safeAreaBar(edge: .top, spacing: 0) {
      HeaderBar {
        if isPresented, desk == nil {
          RoundButton("Close", "xmark", id: "put_back.close") { dismiss() }
        }
      }
      .padding(.top, Space.l).padding(.bottom, Space.tight)
    }
    .safeAreaInset(edge: .bottom) { if !textSize.isAccessibilitySize { foot } }
    .background(Tint.canvas)
    // Also when the bots are paused or go on, here or from elsewhere.
    .task(id: stage.host.link) { await model.read() }
    .accessibilityElement(children: .contain).accessibilityIdentifier("put_back")
  }

  @ViewBuilder private var empty: some View {
    if model.isLoaded {
      Hero(.app, state: .done, title: Text("Your Mac never came back from a backup"))
    } else if let problem = model.problem {
      Hero(.app, state: .asleep, title: Text(verbatim: problem))
    } else {
      ProgressView()
    }
  }

  @ViewBuilder private var foot: some View {
    if model.restore?.paused == true {
      StepButtons {
        if let problem = model.problem {
          FootLine(Text(verbatim: problem), isDanger: true, id: "put_back.problem") {}
        }
        Pill(size: .large, id: "put_back.go_on") {
          Task { await model.goOn() }
        } words: {
          Text(PutBackWords.goOn)
        }
        .disabled(model.isBusy || !stage.host.link.isLive)
      }
      .padding(.bottom, Space.s)
    } else if model.restore == nil, model.problem != nil {
      StepButtons {
        Pill("Try again", size: .large, id: "put_back.again") { Task { await model.read() } }
      }
      .padding(.bottom, Space.s)
    }
  }
}

/// All of the page but its header and its button.
struct PutBackPage: View {
  let restore: RestoreView
  let lost: Int?
  var unchecked: [ClientEntry] = []
  var now = Date()

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      VStack(alignment: .leading, spacing: Space.s) {
        Text(PutBackWords.title(restore.kind)).titleLetters().foregroundStyle(Tint.ink)
          .accessibilityAddTraits(.isHeader)
        VStack(alignment: .leading, spacing: Space.xs) {
          Text(PutBackWords.asItWas(restore.setAt, now: now))
            .accessibilityIdentifier("put_back.time")
          Text(PutBackWords.after(restore.kind, lost: lost))
            .accessibilityIdentifier("put_back.gap")
          if restore.paused { Text(PutBackWords.waits) }
        }
        .font(Letters.second).foregroundStyle(Tint.text2)
      }
      .fixedSize(horizontal: false, vertical: true)
      .padding(.horizontal, Space.page).padding(.top, Space.l)
      group(PutBackWords.first, "exclamationmark.circle", PutBackWords.firstRows(restore))
      group(
        PutBackWords.unchecked, "questionmark.circle",
        PutBackWords.uncheckedRows(unchecked, now: now))
      if !unchecked.isEmpty {
        Text(PutBackWords.uncheckedNote).font(Letters.second).foregroundStyle(Tint.text2)
          .fixedSize(horizontal: false, vertical: true)
          .padding(.horizontal, Space.page).padding(.vertical, Space.xs)
          .accessibilityIdentifier("put_back.unchecked")
      }
      group(PutBackWords.signIn, "link", PutBackWords.accountRows(restore.signIn))
      group(PutBackWords.grants, "checkmark.shield", PutBackWords.grantRows(restore.grants))
      group(PutBackWords.automations, "clock", PutBackWords.automationRows(restore.automations))
      group(
        PutBackWords.settings, "slider.horizontal.3", PutBackWords.settingRows(restore.settings))
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.bottom, Space.xl)
  }

  /// Names come from services and from what a bot made, so none of them is read as Markdown.
  @ViewBuilder private func group(
    _ title: String, _ symbol: String, _ rows: [PutBackWords.Row]
  ) -> some View {
    if !rows.isEmpty {
      GroupLabel("\(title)")
      ForEach(rows) { row in
        TileRow(
          row.symbol ?? symbol, title: Text(MarkedText.attributed(row.title)),
          line: row.line.map { Text(MarkedText.attributed($0)) }
        )
        .padding(.horizontal, Space.page).padding(.vertical, Space.ten)
        .accessibilityIdentifier("put_back.row.\(row.id)")
      }
    }
  }
}
