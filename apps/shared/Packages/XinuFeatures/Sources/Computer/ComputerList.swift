import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// All computers of the bots, each with a small picture while its row is on the screen.
struct ComputerList: View {
  let host: any ComputerHost
  let stage: Stage
  @State private var computers: [ComputerInfo]?
  @State private var problem: String?
  @State private var isCaptured = false
  @Environment(\.botFaces) private var faces

  var body: some View {
    SidePage("Computers", id: "computers") {
      LazyVStack(alignment: .leading, spacing: Space.xl) {
        ForEach(computers ?? [], id: \.id) { info in
          ComputerRow(
            info: info, bot: faces.first { $0.slug == info.work?.bot }, host: host,
            isCovered: isCaptured
          ) {
            Task {
              await stage.perform(
                .open(surface: ComputerSurface.id, ComputerSurface.parameters(info.id)), card: nil)
            }
          }
          // Another state of it has another line.
          .id("\(info.id) \(info.state.rawValue)")
        }
      }
      .frame(maxWidth: Size.macCard).frame(maxWidth: .infinity)
      .padding(.horizontal, Space.page).padding(.top, Space.s)
      if computers?.isEmpty == true || problem != nil {
        Hero(
          .app, state: .asleep,
          title: problem.map { Text(verbatim: $0) } ?? Text("No computers yet"),
          line: problem == nil ? Text("A bot gets one when its work needs a browser.") : nil
        )
        .padding(.top, Space.xxl)
      } else if computers == nil {
        ProgressView().frame(maxWidth: .infinity).padding(.top, Space.xxl)
      }
    } buttons: {
    }
    .watchesCapture(isLetIn: false) { isCaptured = $0 }
    .task(id: Moment(news: host.computerNews, isLive: host.link.isLive)) {
      guard host.link.isLive else { return }
      do {
        computers = try await host.computers()
        problem = nil
      } catch {
        if !Task.isCancelled, computers == nil { problem = Words.problem(error) }
      }
    }
  }

  private struct Moment: Equatable {
    let news: Int
    let isLive: Bool
  }
}

private struct ComputerRow: View {
  let info: ComputerInfo
  let bot: BotFace?
  let host: any ComputerHost
  let isCovered: Bool
  let open: () -> Void

  var body: some View {
    Button(action: open) {
      VStack(alignment: .leading, spacing: Space.m) {
        if info.state == .awake, info.control.holder != .owner {
          SmallPicture(
            model: ComputerModel(info.id, isSmall: true, host: host), isCovered: isCovered)
        }
        TileRow(
          "display", title: Text(verbatim: info.name),
          line: Text(verbatim: ComputerWords.state(info, bot: bot?.name)))
      }
      .padding(Space.card).ground(.card)
    }
    .buttonStyle(RowStyle())
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("computers.\(info.id)")
  }
}

/// One picture every ten seconds, as long as it is on the screen (rule 2 of L54).
private struct SmallPicture: View {
  @State private var model: ComputerModel
  let isCovered: Bool
  @Environment(\.scenePhase) private var scenePhase

  init(model: ComputerModel, isCovered: Bool) {
    _model = State(initialValue: model)
    self.isCovered = isCovered
  }

  private static let ratio: CGFloat = 16 / 10

  var body: some View {
    Tint.fillSoft.aspectRatio(Self.ratio, contentMode: .fit)
      .overlay {
        if let image = model.picture?.image, !isCovered { image.resizable().scaledToFit() }
      }
      .clipped(to: .field)
      .accessibilityHidden(true)
      .onAppear { model.begin() }
      .onDisappear { model.leave() }
      .onChange(of: scenePhase) { _, phase in model.moved(to: phase) }
  }
}
