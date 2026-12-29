import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync

/// What was decided, allowed and done, as the Mac wrote it down, and a field to look through it.
struct LogPage: View {
  let workspace: Workspace
  let roster: RosterModel
  let stage: Stage
  @State private var reader: LogReader
  @State private var words = ""
  @State private var kind: String?

  init(workspace: Workspace, roster: RosterModel, stage: Stage) {
    (self.workspace, self.roster, self.stage) = (workspace, roster, stage)
    _reader = State(initialValue: LogReader(workspace: workspace))
  }

  var body: some View {
    SidePage("What was done", id: "log") {
      VStack(alignment: .leading, spacing: Space.l) {
        VStack(alignment: .leading, spacing: Space.m) {
          TextField("Look for a word, such as calendar", text: $words).plainEntry()
            .font(Letters.message).entryLook().submitLabel(.search).onSubmit(look)
            .accessibilityIdentifier("log.words")
          if kind != "sent" {
            Pill("What I sent", symbol: "paperplane", .pale, size: .small, id: "log.sent") {
              kind = "sent"
            }
          }
          Sentence {
            Text("Show")
            InlinePill(
              kind == "sent"
                ? "what I sent" : LogLine.kinds.first { $0.kind == kind }?.words ?? "everything",
              id: "log.kind"
            ) {
              if kind != nil { Button("everything") { kind = nil } }
              ForEach(LogLine.kinds.filter { $0.kind != kind }, id: \.kind) { other in
                Button(other.words) { kind = other.kind }
              }
            }
          }
          .font(Letters.message).foregroundStyle(Tint.ink)
        }
        .padding(.horizontal, Space.page)
        found
      }
      .padding(.top, Space.l)
    } buttons: {
    }
    .onChange(of: kind) { look() }
    .onChange(of: words) { if words.isEmpty { look() } }
    .rereads(workspace, stage, on: kind == "sent" ? workspace.news.sent + workspace.news.jumps : 0)
    {
      if reader.isEmpty { await begin() } else if kind == "sent" { await reader.refreshSent() }
    }
    .task(id: reader.nextSend) {
      guard let until = reader.nextSend else { return }
      do {
        try await Task.sleep(for: .milliseconds(max(0, until - workspace.now().millis) + 150))
      } catch { return }
      if workspace.link.isLive { await reader.refreshSent() }
    }
  }

  private func look() { Task { await begin() } }
  private func begin() async { await reader.look(for: words, kind: kind) }

  @ViewBuilder private var found: some View {
    if !workspace.link.isLive, reader.isEmpty {
      note("The log stands on your Mac, and it cannot be reached.", id: "log.offline")
    } else {
      LazyVStack(alignment: .leading, spacing: 0) {
        ForEach(reader.sent, id: \.id) { item in
          sentRow(item)
        }
        ForEach(reader.entries, id: \.n) { entry in
          let line = LogLine(entry, bots: reader.bots, cards: reader.cards)
          ListRow(
            Text(MarkedText.attributed(line.title)),
            line: Text(
              MarkedText.attributed(
                line.line(name, at: Words.moment(Date(millis: entry.at), now: workspace.now()))))
          ) {
            Tile(line.symbol)
          }
          .accessibilityElement(children: .combine).accessibilityIdentifier("log.entry")
        }
      }
      if let problem = reader.problem {
        note(problem, id: "log.problem")
        again("Try again")
      } else if !reader.hasLooked {
        ComingRows("The log is on its way")
      } else if !reader.isAtTheStart {
        again(reader.isEmpty ? "Look further back" : "Show older ones")
      } else if reader.isEmpty {
        note(
          words.isEmpty && kind == nil
            ? "What your bots do and what you allow will stand here."
            : "Nothing like that was done.",
          id: "log.empty")
      }
    }
  }

  private func sentRow(_ item: SentItem) -> some View {
    let when = Date(millis: item.at).formatted(date: .abbreviated, time: .shortened)
    return VStack(alignment: .leading, spacing: Space.s) {
      Text(MarkedText.attributed(item.recipient)).font(Letters.lead)
      Text(MarkedText.attributed(item.what)).font(Letters.message).textSelection(.enabled)
      Text(verbatim: "\(when) · \(name(item.bot)) · \(Words.space(item.space))")
      Text(verbatim: item.authority + " · " + item.result)
      if let receipt = item.receipt {
        Text(MarkedText.attributed(receipt)).textSelection(.enabled)
      }
      if let card = item.cardId {
        Sentence {
          Pill("Open in talk", .pale, size: .small, id: "log.open") {
            stage.open(card, in: item.threadId)
          }
          if let until = item.undoUntil, until > workspace.now().millis {
            // Only the end of the offer changes the button.
            let start = Date.now
            let end = start.addingTimeInterval(
              Date(millis: until).timeIntervalSince(workspace.now()))
            TimelineView(.explicit([start, end])) { tick in
              if tick.date < end && workspace.now().millis < until {
                Pill("Undo", .pale, size: .small, id: "log.undo") {
                  Task {
                    do {
                      guard let record = try await workspace.store.card(card) else {
                        stage.open(card, in: item.threadId)
                        return
                      }
                      await stage.perform(
                        .answer(CardAnswerBody(action: "undo", ["actionId": .string(item.id)])),
                        card: record)
                      await begin()
                    } catch { stage.problem = Words.problem(error) }
                  }
                }.disabled(!workspace.link.isLive)
              }
            }
          }
        }
      }
      Divider()
    }
    .font(Letters.second).foregroundStyle(Tint.ink).fixedSize(horizontal: false, vertical: true)
    .padding(.horizontal, Space.page).padding(.top, Space.m)
    .accessibilityElement(children: .contain).accessibilityIdentifier("log.sent.item")
  }

  private func again(_ words: String) -> some View {
    QuietAction(to: Text(verbatim: words), id: "log.more") { Task { await reader.more() } }
      .disabled(!workspace.link.isLive || reader.isBusy).padding(.horizontal, Space.page)
  }

  private func note(_ words: String, id: String) -> some View {
    Text(verbatim: words).font(Letters.second).foregroundStyle(Tint.text2)
      .fixedSize(horizontal: false, vertical: true).padding(.horizontal, Space.page)
      .accessibilityIdentifier(id)
  }

  private func name(_ bot: Slug) -> String { roster.entry(bot)?.face.name ?? Words.space(bot) }
}
