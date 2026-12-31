import Look
import Observation
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync

/// One meeting: what the bot made of it, each point with its place, and every word below.
public enum MeetingSurface: Surface {
  public static let id = "meeting"

  static func route(_ meeting: MeetingId) -> SurfaceRoute {
    SurfaceRoute(surface: id, parameters: ["id": meeting])
  }

  @ViewBuilder public static func screen(
    _ parameters: [String: String], _ context: SurfaceContext
  ) -> some View {
    if let workspace = context.stage.host as? Workspace, let id = parameters["id"] {
      MeetingScreen(model: MeetingModel(id, workspace: workspace), stage: context.stage)
    }
  }
}

@MainActor @Observable
final class MeetingModel {
  @ObservationIgnored let workspace: Workspace
  let id: MeetingId
  private(set) var meeting: MeetingRecord?
  private(set) var lines: [MeetingLine] = []
  private(set) var isGone = false
  private(set) var problem: String?
  /// So often the transcript is read again while it still grows.
  static let step: Duration = .seconds(10)

  init(_ id: MeetingId, workspace: Workspace) { (self.id, self.workspace) = (id, workspace) }

  var state: MeetingsModel.State { MeetingsModel.State(workspace) }

  func load() async {
    do {
      let page = try await workspace.meeting(id)
      (meeting, lines, problem) = (page.meeting, page.transcript, nil)
    } catch is CancellationError {} catch let error as DaemonError where error.isGone {
      (meeting, lines, isGone) = (nil, [], true)
    } catch { problem = Words.problem(error) }
  }

  /// For as long as the page is there.
  func follow() async {
    await load()
    while !Task.isCancelled, meeting?.state == .taking {
      do { try await Task.sleep(for: Self.step) } catch { return }
      await load()
    }
  }

  func end() async {
    do { try await workspace.endMeeting(id) } catch { problem = Words.problem(error) }
    await load()
  }

  /// The first line that a point names and that is there, with its time.
  func place(of point: [Int]) -> MeetingLine? {
    let wanted = Set(point)
    return lines.first { wanted.contains($0.n) }
  }
}

struct MeetingScreen: View {
  @State private var model: MeetingModel
  private let stage: Stage
  /// The line that a point led to.
  @State private var shown: Int?
  @State private var sound: SavedFile?
  @State private var isBusy = false
  @State private var dropsSound = false
  @Environment(\.meetingDesk) private var desk
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  init(model: MeetingModel, stage: Stage) {
    _model = State(initialValue: model)
    self.stage = stage
  }

  var body: some View {
    ScrollViewReader { scroll in
      SidePage("Meeting", id: "meeting", isList: true) {
        LazyVStack(alignment: .leading, spacing: 0) {
          if let problem = model.problem {
            Banner(Text(verbatim: problem)).frame(maxWidth: .infinity)
          }
          if let meeting = model.meeting {
            head(meeting)
            if let notes = meeting.notes { self.notes(notes, scroll) }
            transcript
            foot(meeting)
          } else if model.isGone {
            Text("This meeting was deleted.").font(Letters.message).foregroundStyle(Tint.text2)
              .accessibilityIdentifier("meeting.gone")
          } else if model.problem == nil {
            ComingRows("Loading the meeting").padding(.horizontal, -Space.page)
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Space.page).padding(.top, Space.m).padding(.bottom, Space.xxl)
      }
    }
    .refreshable { await model.load() }
    .task(id: model.state) { await model.follow() }
    .fileExporter(
      isPresented: Binding(get: { sound != nil }, set: { if !$0 { sound = nil } }),
      document: sound, contentType: .data, defaultFilename: "Meeting.wav"
    ) { result in
      sound = nil
      TalkFile.finished(result, on: stage)
    }
    .confirmationDialog("Delete the sound of this meeting?", isPresented: $dropsSound) {
      Button("Delete the sound", role: .destructive) { desk?.dropSound(of: model.id) }
    } message: {
      Text("The transcript and the notes stay.")
    }
  }

  private func head(_ meeting: MeetingRecord) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text(MarkedText.attributed(MeetingWords.title(meeting))).font(Letters.title)
        .foregroundStyle(Tint.ink).accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier("meeting.title")
      Text(verbatim: MeetingWords.line(meeting, now: model.workspace.now())).font(Letters.second)
        .foregroundStyle(Tint.text2).accessibilityIdentifier("meeting.state")
      HStack(spacing: Space.l) {
        if meeting.state == .taking {
          Pill("End", size: .small, id: "meeting.end") { end() }.disabled(isBusy)
        }
        WordButton("Open the talk", .ink, id: "meeting.talk") { stage.talk = meeting.threadId }
      }
    }
    .fixedSize(horizontal: false, vertical: true)
  }

  private func end() {
    isBusy = true
    Task {
      if let desk, desk.now?.meeting.remote == model.id {
        await desk.end()
      } else {
        await model.end()
      }
      isBusy = false
    }
  }

  // MARK: The notes

  @ViewBuilder private func notes(_ notes: MeetingNotes, _ scroll: ScrollViewProxy) -> some View {
    SheetHeading("Summary")
    Text(MarkedText.attributed(notes.summary)).font(Letters.message).foregroundStyle(Tint.ink)
      .textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
      .padding(.top, Space.xs).accessibilityIdentifier("meeting.summary")
    part("Decisions", "decision", notes.decisions.map { ($0.text, $0.lines) }, scroll)
    part("Tasks", "task", notes.tasks.map { (MeetingWords.task($0), $0.lines) }, scroll)
    part("Open questions", "question", notes.questions.map { ($0.text, $0.lines) }, scroll)
  }

  @ViewBuilder private func part(
    _ title: String, _ id: String, _ points: [(text: String, lines: [Int])],
    _ scroll: ScrollViewProxy
  ) -> some View {
    if !points.isEmpty {
      SheetHeading(title)
      ForEach(Array(points.enumerated()), id: \.offset) { index, point in
        let place = model.place(of: point.lines)
        Button {
          guard let place else { return }
          shown = place.n
          withAnimation(Motion.unless(reduceMotion)) { scroll.scrollTo(place.n, anchor: .center) }
        } label: {
          HStack(alignment: .firstTextBaseline, spacing: Space.m) {
            Text(MarkedText.attributed(point.text)).font(Letters.message)
              .foregroundStyle(Tint.ink).multilineTextAlignment(.leading)
              .frame(maxWidth: .infinity, alignment: .leading)
            if let place {
              Text(verbatim: MeetingWords.clock(place.at)).font(Letters.small.monospacedDigit())
                .foregroundStyle(Tint.text2)
            }
          }
          .fixedSize(horizontal: false, vertical: true)
          .padding(.vertical, Space.s).frame(minHeight: Size.touch).contentShape(.rect)
        }
        .buttonStyle(.plain).disabled(place == nil)
        .accessibilityHint(place == nil ? Text(verbatim: "") : Text("Shows where it was said"))
        .accessibilityIdentifier("meeting.\(id).\(index)")
      }
    }
  }

  // MARK: Every word

  @ViewBuilder private var transcript: some View {
    if !model.lines.isEmpty {
      SheetHeading("What was said")
      ForEach(model.lines, id: \.n) { line in
        HStack(alignment: .firstTextBaseline, spacing: Space.m) {
          Text(verbatim: MeetingWords.clock(line.at)).font(Letters.small.monospacedDigit())
            .foregroundStyle(Tint.text2)
          VStack(alignment: .leading, spacing: 0) {
            if line.who == .mac {
              Text("From the Mac").font(Letters.small).foregroundStyle(Tint.text2)
            }
            Text(MarkedText.attributed(line.text)).font(Letters.message)
              .foregroundStyle(Tint.ink).textSelection(.enabled)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.vertical, Space.tight)
        .background {
          if shown == line.n {
            Color.clear.ground(.marked).padding(.horizontal, -Space.s)
          }
        }
        .id(line.n)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(shown == line.n ? .isSelected : [])
        .accessibilityIdentifier("meeting.line.\(line.n)")
      }
    }
  }

  // MARK: What the owner can do with it

  @ViewBuilder private func foot(_ meeting: MeetingRecord) -> some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      if let desk, desk.kept[meeting.id] != nil {
        WordButton("Save the sound…", .ink, id: "meeting.sound.save") { save(desk) }
          .disabled(isBusy)
        WordButton("Delete the sound", id: "meeting.sound.delete") { dropsSound = true }
      }
      if meeting.state != .taking {
        WordButton("Delete this meeting…", id: "meeting.delete") {
          stage.surface = SurfaceRoute(
            surface: PurgeSurface.id, parameters: ["refs": meeting.id])
        }
      }
    }
    .padding(.top, Space.xl)
  }

  private func save(_ desk: MeetingDesk) {
    isBusy = true
    Task {
      do { sound = SavedFile(data: try await desk.soundFile(of: model.id)) } catch {
        stage.problem = "The sound of this meeting cannot be read any more."
      }
      isBusy = false
    }
  }
}
