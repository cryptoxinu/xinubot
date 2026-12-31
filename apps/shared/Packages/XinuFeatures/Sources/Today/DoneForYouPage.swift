import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// What bots did outside without a tap of the owner's, and why they could. What still waits can be taken back here.
struct DoneForYouPage: View {
  let roster: RosterModel
  let stage: Stage
  let go: (Place) -> Void
  @State private var rows: [ActivityRow]?
  @State private var problem: String?
  static let days = 7

  private var workspace: Workspace { roster.workspace }

  var body: some View {
    SidePage("Done for you", id: "activity", isList: true) {
      LazyVStack(alignment: .leading, spacing: 0) {
        if let rows, rows.isEmpty {
          Hero(
            .app, state: .done, title: Text("Nothing was done without asking"),
            line: Text("What your bots send or change by your rules stands here for a week.")
          )
          .padding(.top, Space.xl)
        } else if let rows {
          Text("In the last week your bots did this without asking, by your rules.")
            .font(Letters.second).foregroundStyle(Tint.text2)
            .padding(.horizontal, Space.page).padding(.bottom, Space.s)
          ForEach(rows, id: \.actionId) { row($0) }
        } else if let words = problem ?? away {
          Text(verbatim: words).font(Letters.second).foregroundStyle(Tint.text2)
            .padding(.horizontal, Space.page).padding(.top, Space.l)
        } else {
          ComingRows("The list is on its way")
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

  /// Only one that waits counts its seconds. No clock runs for the others.
  @ViewBuilder private func row(_ done: ActivityRow) -> some View {
    if done.state == .waiting, let until = done.undoUntil {
      Countdown(until: Date(millis: until), now: workspace.now) { line(done, at: $0) }
    } else {
      line(done, at: workspace.now())
    }
  }

  private func line(_ done: ActivityRow, at now: Date) -> some View {
    let bot = roster.face(of: done.threadId)
    let undo = DoneForYou.undo(done, now: now)
    return DayRow(
      id: "activity.\(done.actionId)", title: done.title,
      line: DoneForYou.line(done, by: bot.name, now: now),
      time: Words.when(Date(millis: done.at), now: now),
      acts: undo.map { mutation in
        [DayAct(id: "activity.undo", words: "Undo") { Task { await takeBack(done, mutation) } }]
      } ?? [],
      open: {
        if let card = done.cardId {
          stage.open(card, in: done.threadId)
        } else {
          go(.thread(done.threadId))
        }
      },
      picture: { Avatar(bot, state: .idle, size: Size.tile) }
    )
  }

  private func takeBack(_ done: ActivityRow, _ mutation: Mutation) async {
    do { try await stage.host.queue(mutation) } catch {
      stage.problem = Words.problem(error)
      return
    }
    if await stage.say(DoneLine(DoneForYou.takenBack(done)), whenHeard: mutation) { await load() }
  }

  private func load() async {
    do {
      let answer: ActivityAnswer = try await workspace.load(
        ReadPath.path("/activity", ["days": "\(Self.days)"]))
      (rows, problem) = (answer.rows, nil)
    } catch is CancellationError {} catch { problem = Words.problem(error) }
  }
}

/// The words of one row, and what takes it back.
enum DoneForYou {
  /// How it stands, what it was, and why it needed no answer, each on a line of its own.
  static func line(_ row: ActivityRow, by bot: String, now: Date) -> String {
    [state(row, now: now), row.text, "\(row.why) · \(bot)"].compactMap(\.self)
      .joined(separator: "\n")
  }

  /// Nil: it is done, which is what the list says of everything in it.
  static func state(_ row: ActivityRow, now: Date) -> String? {
    switch row.state {
    case .waiting:
      let seconds = secondsLeft(row, now: now)
      return seconds > 0 ? "Goes in \(seconds) s" : "Sending"
    case .sent: return "On its way. No answer yet that it arrived"
    case .confirmed: return nil
    case .unknown: return row.cardId == nil ? "It may have been done" : "It may have gone"
    }
  }

  /// The same answer that the card of the message takes. Nil: it is too late, or nothing waits.
  static func undo(_ row: ActivityRow, now: Date) -> Mutation? {
    guard let card = row.cardId, row.state == .waiting, secondsLeft(row, now: now) > 0 else {
      return nil
    }
    let body = CardAnswerBody(action: "undo", ["actionId": .string(row.actionId)])
    return Mutation(
      kind: .answer, route: "POST /cards/\(card)/answer", body: ["answer": body.answer],
      threadId: row.threadId, cardId: card)
  }

  static func takenBack(_ row: ActivityRow) -> String {
    "“\(row.title)” is taken back. It is a draft again."
  }

  private static func secondsLeft(_ row: ActivityRow, now: Date) -> Int {
    guard let until = row.undoUntil else { return 0 }
    return max(0, Int((Double(until - now.millis) / 1000).rounded(.up)))
  }
}
