import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync
import XinuWords

/// How this device reaches the Mac now, and which relay may help when there is no direct way (R-353).
struct ConnectionPage: View {
  let workspace: Workspace
  let stage: Stage
  let go: (Place) -> Void
  @State private var problem: String?

  private var connection: Connection { workspace.connection }

  var body: some View {
    SidePage("Connection", id: "connection") {
      if let view = connection.view {
        VStack(alignment: .leading, spacing: Space.l) {
          let words = WayWords(workspace, view)
          Hero(
            .app, state: workspace.link.isLive ? .done : .waiting,
            title: Text(verbatim: words.title), line: Text(verbatim: words.line)
          )
          .accessibilityIdentifier("connection.way")
          if view.spent { spent(view) }
          if view.relay(.own) != nil {
            choices(view)
            ours(view)
          }
          Text(Self.seen).font(Letters.small).foregroundStyle(Tint.text2)
        }
        .padding(.horizontal, Space.page)
      } else {
        Hero(
          .app, state: .waiting, title: Text("Not known yet"),
          line: Text("Your Mac says it as soon as it is connected."))
      }
    } buttons: {
      if let view = connection.view {
        if view.relay(.own) == nil {
          Pill("Add your own relay", size: .large, id: "connection.add") { go(.ownRelay) }
        } else {
          Pill("Change or remove our relay", .pale, size: .large, id: "connection.change") {
            go(.ownRelay)
          }
        }
      }
    }
    // The figures of the month make no event.
    .task { await connection.read() }
  }

  /// What the proof in `daemon/test/link/sealed.test.ts` found at our relay. The whole of it is in
  /// `docs/operations/relay.md`.
  private static let seen: LocalizedStringKey =
    "Whoever runs a relay can see that your devices and your Mac connect, when, from which internet addresses, and how much they send. They cannot read your messages, files or notices, and they cannot pretend to be your Mac. Your Mac stays on both relays, so a change here cuts nobody off."

  // MARK: The choice

  private func choices(_ view: LinkView) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      Text("When there is no direct way").font(Letters.second.semibold).foregroundStyle(Tint.ink)
        .accessibilityAddTraits(.isHeader)
      ForEach(view.choices, id: \.rawValue) { choice in
        AnswerRow(
          Text(verbatim: choice.name), line: Text(verbatim: WayWords.meaning(choice)),
          isPicked: choice == (connection.trying ?? view.choice),
          id: "connection.\(choice.rawValue)"
        ) { choose(choice) }
        .disabled(connection.trying != nil)
      }
      Group {
        if connection.trying != nil {
          Text("Trying it first. Nothing is cut meanwhile.")
        } else if let problem {
          Text(verbatim: problem)
        }
      }
      .font(Letters.second).foregroundStyle(Tint.ink)
      .accessibilityIdentifier("connection.problem")
    }
  }

  private func choose(_ choice: LinkChoice) {
    attempt { try await connection.choose(choice) }
  }

  private func attempt(_ work: @escaping @MainActor () async throws -> Void) {
    problem = nil
    Task {
      do { try await work() } catch {
        guard let view = connection.view else { return }
        problem = WayWords(workspace, view).words(for: error)
      }
    }
  }

  // MARK: Our relay

  /// The month's amount is used. Only with "Our relay only" is there something to answer (R-363).
  private func spent(_ view: LinkView) -> some View {
    VStack(alignment: .leading, spacing: Space.m) {
      TileRow(
        "gauge.with.dots.needle.100percent",
        title: Text("Our relay has used its share for this month"),
        line: Text(
          view.choice == .own
            ? "Without a direct way you are not connected until you choose."
            : "The free relay takes over until the month ends."))
      if view.choice == .own {
        Pill("Use the free relay", size: .large, id: "connection.use_free") { choose(.free) }
        if let spend = view.spend, let step = spend.step {
          Pill("\(step) more for \(spend.stepPrice)", .pale, size: .large, id: "connection.more") {
            attempt { try await connection.allowMore() }
          }
        }
      }
    }
    .padding(Space.l).ground(.card)
  }

  @ViewBuilder private func ours(_ view: LinkView) -> some View {
    if let relay = view.relay(.own) {
      VStack(alignment: .leading, spacing: Space.s) {
        Text("Our relay").font(Letters.second.semibold).foregroundStyle(Tint.ink)
          .accessibilityAddTraits(.isHeader)
        Facts {
          FactRow(Text("Address")) { Text(verbatim: relay.url).exactly() }
          if let line = view.ownLine { FactRow(Text("Now")) { Text(verbatim: line) } }
          FactRow(Text("Free relay")) { Text(verbatim: view.freeLine) }
          if let spend = view.spend {
            FactRow(Text("Passed on")) { Text(verbatim: spend.used) }
            FactRow(Text("Costs")) { Text(verbatim: spend.estimate) }
          }
        }
      }
    }
  }
}
