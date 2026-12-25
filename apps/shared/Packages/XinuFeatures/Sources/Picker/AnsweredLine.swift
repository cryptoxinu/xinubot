import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore

/// Under the last message of a run: which model answered, and why (R-563). Only an answer of Automatic's has it.
struct AnsweredLine: View {
  let answered: AnsweredBy
  let opens: SurfaceRoute
  let stage: Stage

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
      if answered.offer == .strongToday {
        QuietAction(to: Text("Use the strong model today anyway"), id: "answered.strong") {
          Task { await strongToday() }
        }
        .padding(.top, Space.s)
      }
    }
    .padding(.horizontal, Space.l)
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private func act(_ effect: ActionEffect) { Task { await stage.perform(effect, card: nil) } }

  /// It holds until the day ends, and the limit of the day stays.
  private func strongToday() async {
    do {
      _ = try await stage.host.now(Self.strong(today: true))
      stage.done = DoneLine(
        "Strong models are back for today.", undo: Self.strong(today: false))
    } catch is CancellationError {} catch { stage.problem = Words.problem(error) }
  }

  static func strong(today isOn: Bool) -> Mutation {
    Mutation(kind: .other, route: "POST /models/automatic", body: ["strongToday": .bool(isOn)])
  }

  /// The messages that have the line: of each run only the last one.
  static func shown(in messages: [MessageRecord]) -> [MessageId: AnsweredBy] {
    var last: [RunId: MessageRecord] = [:]
    for message in messages where message.role == .bot {
      if let run = message.runId { last[run] = message }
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

  var body: some View {
    Banner(Text(verbatim: line.words).exactly()) {
      if let undo = line.undo {
        WordButton("Undo", .ink, id: "done.undo") {
          stage.done = nil
          Task { await stage.perform(.now(undo), card: nil) }
        }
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
