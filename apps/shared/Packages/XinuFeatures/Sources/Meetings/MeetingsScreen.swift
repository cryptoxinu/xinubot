import Look
import Observation
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync

/// Every meeting that a Mac of the owner's has written down, on all their devices. On the Mac one begins here too.
public enum MeetingsSurface: Surface {
  public static let id = "meetings"

  static func route() -> SurfaceRoute { SurfaceRoute(surface: id) }

  @ViewBuilder public static func screen(
    _ parameters: [String: String], _ context: SurfaceContext
  ) -> some View {
    if let workspace = context.stage.host as? Workspace {
      MeetingsScreen(model: MeetingsModel(workspace: workspace), stage: context.stage)
    }
  }
}

/// The list as the bots have it now. The app keeps none of it.
@MainActor @Observable
final class MeetingsModel {
  @ObservationIgnored let workspace: Workspace
  private(set) var meetings: [MeetingRecord]?
  private(set) var hasMore = false
  private(set) var problem: String?

  init(workspace: Workspace) { self.workspace = workspace }

  /// What else has to be read again for: something began, ended or was deleted, or this device was away.
  struct State: Equatable {
    let isLive: Bool
    let changes: Int
    let purges: Int
    let jumps: Int

    @MainActor init(_ workspace: Workspace) {
      (isLive, changes) = (workspace.link.isLive, workspace.news.meetings)
      (purges, jumps) = (workspace.news.library.purges, workspace.news.jumps)
    }
  }
  var state: State { State(workspace) }

  func load() async {
    do {
      let page = try await workspace.meetings()
      (meetings, hasMore, problem) = (page.meetings, page.more, nil)
    } catch is CancellationError {} catch { problem = Words.problem(error) }
  }

  func more() async {
    guard hasMore, let last = meetings?.last else { return }
    do {
      let page = try await workspace.meetings(before: last.id)
      guard meetings?.last?.id == last.id else { return }
      meetings? += page.meetings
      hasMore = page.more
    } catch is CancellationError {} catch { problem = Words.problem(error) }
  }
}

struct MeetingsScreen: View {
  @State private var model: MeetingsModel
  private let stage: Stage
  @State private var title = ""
  @State private var wish = ""
  @Environment(\.meetingDesk) private var desk

  init(model: MeetingsModel, stage: Stage) {
    _model = State(initialValue: model)
    self.stage = stage
  }

  var body: some View {
    SidePage("Meetings", id: "meetings", isList: true) {
      VStack(alignment: .leading, spacing: 0) {
        if let desk {
          if desk.now == nil { begin(desk) } else { going(desk) }
        } else {
          about(MeetingWords.onPhone)
        }
        if let problem = model.problem {
          Banner(Text(verbatim: problem)).padding(.horizontal, Space.page)
            .frame(maxWidth: .infinity)
        }
        if let meetings = model.meetings {
          ForEach(meetings, id: \.id) { row($0) }
          if model.hasMore {
            WordButton("Earlier ones", id: "meetings.more") { Task { await model.more() } }
              .padding(.horizontal, Space.page).frame(minHeight: Size.touch)
          }
        } else if model.problem == nil {
          ComingRows("Loading your meetings")
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.top, Space.m).padding(.bottom, Space.xxl)
    }
    .refreshable { await model.load() }
    .task(id: model.state) { await model.load() }
  }

  private func about(_ words: String) -> some View {
    Text(verbatim: words).font(Letters.second).foregroundStyle(Tint.text2)
      .fixedSize(horizontal: false, vertical: true)
      .padding(.horizontal, Space.page).padding(.bottom, Space.l)
  }

  // MARK: On the Mac

  private func begin(_ desk: MeetingDesk) -> some View {
    VStack(alignment: .leading, spacing: Space.m) {
      TextField("What is it about?", text: $title).font(Letters.message).entryLook()
        .onChange(of: title) { _, new in
          // A space at its end belongs to the next word.
          if new.unicodeScalars.count > MeetingDesk.longestTitle { title = MeetingDesk.short(new) }
        }
        .accessibilityIdentifier("meetings.title")
      TextField(
        "What should the notes look out for?", text: $wish, axis: .vertical
      )
      .font(Letters.message).entryLook().lineLimit(1...Size.fieldLines)
      .accessibilityIdentifier("meetings.wish")
      Sentence {
        Text("I listen to")
        InlinePill(MeetingWords.hears(desk.options.hearsMac), id: "meetings.hears") {
          Button(MeetingWords.hears(!desk.options.hearsMac)) { desk.options.hearsMac.toggle() }
        }
      }
      .font(Letters.message).foregroundStyle(Tint.ink)
      Sentence {
        Text("The sound is")
        InlinePill(MeetingWords.sound(isKept: desk.options.keepsSound), id: "meetings.sound") {
          Button(MeetingWords.sound(isKept: !desk.options.keepsSound)) {
            desk.options.keepsSound.toggle()
          }
        }
      }
      .font(Letters.message).foregroundStyle(Tint.ink)
      if let problem = desk.problem {
        Text(verbatim: MeetingWords.problem(problem)).font(Letters.second)
          .foregroundStyle(Tint.danger).fixedSize(horizontal: false, vertical: true)
          .accessibilityIdentifier("meetings.problem")
        if problem == .refused {
          WordButton("Open System Settings", .ink, id: "meetings.settings") { desk.openSettings() }
        }
      }
      Pill("Take notes", symbol: "record.circle", id: "meetings.begin") {
        let (title, wish) = (title, wish)
        Task {
          guard (try? await desk.begin(title: title, wish: wish)) != nil else { return }
          (self.title, self.wish) = ("", "")
        }
      }
      .disabled(desk.isOn)
      Text(verbatim: MeetingWords.about).font(Letters.second).foregroundStyle(Tint.text2)
        .fixedSize(horizontal: false, vertical: true)
    }
    .padding(.horizontal, Space.page).padding(.bottom, Space.xl)
  }

  private func going(_ desk: MeetingDesk) -> some View {
    MeetingBar(desk: desk) { stage.talk = $0 }
      .padding(.horizontal, Space.page).padding(.bottom, Space.l)
  }

  private func row(_ meeting: MeetingRecord) -> some View {
    Button {
      stage.pageSurface = MeetingSurface.route(meeting.id)
    } label: {
      ListRow(
        Text(MarkedText.attributed(MeetingWords.title(meeting))),
        line: Text(verbatim: MeetingWords.line(meeting, now: model.workspace.now()))
      ) {
        Tile(meeting.state == .taking ? "record.circle" : "text.quote")
      }
      .multilineTextAlignment(.leading)
    }
    .buttonStyle(RowStyle())
    .accessibilityElement(children: .combine).accessibilityAddTraits(.isButton)
    .accessibilityIdentifier("meetings.\(meeting.id)")
  }
}
