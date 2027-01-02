import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// Under the last message of a run: which model answered, and why (R-563). Only an answer of Automatic's has it.
struct AnsweredLine: View {
  let answered: AnsweredBy
  let opens: SurfaceRoute
  let stage: Stage
  let thread: ThreadModel

  /// The offer is saved with the message. Today's bounds can change while that message stays.
  var offersStrong: Bool {
    guard answered.offer == .strongToday, let state = thread.models?.automatic else { return false }
    return state.isCareful && !state.strongToday && stage.done?.undo != Self.strong(today: false)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Button {
        act(.open(surface: opens.surface, opens.parameters))
      } label: {
        Text(MarkedText.attributed(answered.line)).exactly().font(Letters.small)
          .foregroundStyle(Tint.text2).multilineTextAlignment(.leading)
          .frame(minHeight: Size.target).contentShape(.rect)
      }
      .buttonStyle(RowStyle())
      // The line is low and its area is not.
      .padding(.vertical, -Space.card)
      .accessibilityHint("Opens the choice of the model")
      .accessibilityIdentifier("answered.line")
      if offersStrong {
        QuietAction(to: Text("Use the strong model today anyway"), id: "answered.strong") {
          Task { await strongToday() }
        }
        .padding(.top, Space.s)
        .disabled(thread.changingStrong)
      }
    }
    .padding(.horizontal, Space.l)
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private func act(_ effect: ActionEffect) { Task { await stage.perform(effect, card: nil) } }

  /// It holds until the day ends, and the limit of the day stays.
  func strongToday() async {
    guard offersStrong, !thread.changingStrong else { return }
    thread.changingStrong = true
    defer { thread.changingStrong = false }
    do {
      let state = try await stage.host.now(Self.strong(today: true)).read(AutomaticState.self)
      thread.models?.automatic = state
      guard state.strongToday else { return }
      stage.done = DoneLine(
        "Strong models are back for today.", undo: Self.strong(today: false))
    } catch is CancellationError {} catch { stage.problem = Words.problem(error) }
  }

  static func strong(today isOn: Bool) -> Mutation {
    Mutation(kind: .other, route: "POST /models/automatic", body: ["strongToday": .bool(isOn)])
  }

  /// The messages that have the line: of each run only the last one, once the run is over. Until then nobody knows
  /// which message that is.
  nonisolated static func shown(
    in messages: [MessageRecord], during going: RunId? = nil
  ) -> [MessageId: AnsweredBy] {
    var last: [RunId: MessageRecord] = [:]
    for message in messages where message.role == .bot {
      if let run = message.runId, run != going { last[run] = message }
    }
    return last.values.reduce(into: [:]) { all, message in
      if let answered = message.answeredBy, !answered.line.isEmpty { all[message.id] = answered }
    }
  }
}

/// What was just done, with its way back, over the composer for some seconds.
struct DoneBanner: View {
  let stage: Stage
  let line: DoneLine
  @State private var goesBack = false

  init(stage: Stage, line: DoneLine) { (self.stage, self.line) = (stage, line) }

  var body: some View {
    Banner(Text(verbatim: line.words).exactly()) {
      if let undo = line.undo {
        QuietAction(.undo, id: "done.undo") {
          goesBack = true
          Task {
            await stage.perform(.now(undo), card: nil)
            // Gone only now, as what shows the model looks again when this goes.
            if stage.done?.id == line.id { stage.done = nil }
          }
        }
        .fixedSize().disabled(goesBack)
      }
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("done")
    .task(id: line.id) {
      try? await Task.sleep(for: Self.stays)
      if !Task.isCancelled, stage.done?.id == line.id { stage.done = nil }
    }
  }

  private static let stays: Duration = .seconds(8)
}

extension Stage {
  /// Says what was done once the Mac has it, and not while it waits: only then is there something to take back. False
  /// when it was refused, or when there is no way to the Mac.
  @discardableResult
  func say(_ line: DoneLine, whenHeard mutation: Mutation) async -> Bool {
    guard host.link.isLive else { return false }
    for await item in host.waiting(mutation) {
      switch item?.state {
      case .queued, .sending: continue
      case nil, .accepted:
        done = line
        return true
      default: return false
      }
    }
    return false
  }
}

extension View {
  /// The line about what was just done, at the foot of a page that leads to such things.
  func saysDone(_ stage: Stage) -> some View {
    safeAreaInset(edge: .bottom) {
      if let line = stage.done {
        DoneBanner(stage: stage, line: line).padding(.bottom, Space.s).transition(.opacity)
      }
    }
  }

  /// Keeps what the Mac says of the models for `place`. It looks again when a sheet over the page is gone, when
  /// something was done or taken back, and when the Mac tells the talk of another model (`news`).
  func readsModels(
    for place: PickerPlace, _ workspace: Workspace, _ stage: Stage, news: CardId? = nil,
    offer: MessageId? = nil, into models: Binding<ModelPickerAnswer?>
  ) -> some View {
    let moment = ModelsMoment(
      isLive: workspace.link.isLive, isCovered: stage.surface != nil || stage.signing != nil,
      done: stage.done?.id, news: news, offer: offer)
    return task(id: moment) {
      guard workspace.link.isLive, stage.surface == nil, stage.signing == nil else { return }
      // A reply from before the change or its Undo must not put the old bounds back.
      guard let new = try? await workspace.modelPicker(place.query),
        !Task.isCancelled, stage.done?.id == moment.done
      else { return }
      models.wrappedValue = new
    }
  }
}

private struct ModelsMoment: Equatable {
  let isLive, isCovered: Bool
  let done: UUID?
  let news: CardId?
  let offer: MessageId?
}

extension NoticeCard {
  /// It tells of another model, or that a change was taken back.
  var isAboutModels: Bool { code == "model_changed" || code == "model_info" }
}
