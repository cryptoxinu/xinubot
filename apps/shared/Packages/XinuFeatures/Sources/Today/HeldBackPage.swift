import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// What asked for a notice in the last week and got none, and why. The Mac sends no word of what it was about, so the
/// titles are those of this device.
struct HeldBackPage: View {
  let roster: RosterModel
  let stage: Stage
  let go: (Place) -> Void
  @State private var rows: [HeldBackRow]?
  @State private var notes: [String] = []
  @State private var titles: [String: String] = [:]
  @State private var problem: String?
  static let days = 7

  private var workspace: Workspace { roster.workspace }

  var body: some View {
    SidePage("Held back", id: "held", isList: true) {
      LazyVStack(alignment: .leading, spacing: 0) {
        if let rows, rows.isEmpty {
          Hero(
            .app, state: .done, title: Text("Nothing was held back"),
            line: Text("In the last week everything that asked for a notice got one.")
          )
          .padding(.top, Space.xl)
        } else if let rows {
          Text("In the last week these made no sound. Nothing of them is lost.")
            .font(Letters.second).foregroundStyle(Tint.text2)
            .padding(.horizontal, Space.page).padding(.bottom, Space.s)
          ForEach(rows, id: \.itemId) { row($0) }
        } else if let words = problem ?? away {
          Text(verbatim: words).font(Letters.second).foregroundStyle(Tint.text2)
            .padding(.horizontal, Space.page).padding(.top, Space.l)
        } else {
          ComingRows("The list is on its way")
        }
        ForEach(Array(notes.enumerated()), id: \.offset) { _, note in
          NoteLine(symbol: "envelope", text: Text(verbatim: note))
            .padding(.horizontal, Space.page).padding(.vertical, Space.ten)
        }
      }
    } buttons: {
    }
    .saysDone(stage)
    .rereads(workspace, stage, on: workspace.news.today) { await load() }
  }

  private var away: String? {
    workspace.link.isLive ? nil : "Your Mac cannot be reached. The list is there when it is back."
  }

  private func row(_ held: HeldBackRow) -> some View {
    let bot = roster.face(of: held.threadId)
    let open = { go(.thread(held.threadId)) }
    return DayRow(
      id: "held.\(held.itemId)", title: titles[held.itemId] ?? bot.name,
      line: "\(TodayWords.reason(held.reason)) · \(bot.name)",
      time: Words.when(Date(millis: held.at), now: workspace.now()),
      acts: held.reason == .youSaidLess
        ? [
          DayAct(id: "held.more", words: "Hear of it again") {
            Task { await roster.today.hear(.more, of: held.itemId, stage) }
          }
        ] : [], open: open
    ) {
      Avatar(bot, state: .idle, size: Size.tile)
    }
  }

  private func load() async {
    do {
      let answer: HeldBackAnswer = try await workspace.load(
        ReadPath.path("/attention/held", ["days": "\(Self.days)"]))
      var found: [String: String] = [:]
      for row in answer.rows { found[row.itemId] = await title(row) }
      (rows, titles, problem) = (answer.rows, found, nil)
      notes = answer.notes ?? []
    } catch is CancellationError {} catch { problem = Words.problem(error) }
  }

  /// The card itself where it is here, else what its talk is about.
  private func title(_ row: HeldBackRow) async -> String? {
    if let card = try? await workspace.store.card(row.itemId) { return NeedWords.whole(card) }
    let talk = roster.threads[row.threadId]?.thread.title
    return talk?.isEmpty == false ? talk : nil
  }
}
