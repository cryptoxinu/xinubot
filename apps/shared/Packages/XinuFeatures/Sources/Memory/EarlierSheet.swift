import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// One conversation with an earlier assistant, to read. No bot goes on with it, and nothing in it can be tapped.
struct EarlierSheet: View {
  let now: Date
  let canPurge: Bool
  let load: (_ after: String?) async throws -> EarlierTalk
  let purge: () -> Void
  @State private var talk: EarlierTalk?
  @State private var problem: String?
  @State private var isBusy = false

  var body: some View {
    SidePage("Earlier conversation", id: "earlier", isSheet: true) {
      VStack(alignment: .leading, spacing: Space.l) {
        if let talk {
          EarlierLines(talk: talk, now: now)
          if talk.next != nil {
            QuietAction(to: Text("Show more"), id: "earlier.more") { Task { await more() } }
              .disabled(isBusy)
          }
        } else if problem == nil {
          ComingRows("The conversation is on its way")
        }
        if let problem {
          Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.danger)
            .accessibilityIdentifier("earlier.problem")
        }
      }
      .padding(.horizontal, Space.page).padding(.top, Space.l)
    } buttons: {
      if canPurge, talk != nil {
        WordButton("Delete for good", .danger, id: "earlier.purge") { purge() }
      }
    }
    .task { await more() }
  }

  private func more() async {
    guard !isBusy else { return }
    isBusy = true
    defer { isBusy = false }
    do {
      var next = try await load(talk?.next)
      next.said = (talk?.said ?? []) + next.said
      (talk, problem) = (next, nil)
    } catch is CancellationError {} catch { problem = Words.problem(error) }
  }
}

/// What the two have said. It comes from the files of somebody else, so none of it is read as Markdown.
struct EarlierLines: View {
  let talk: EarlierTalk
  let now: Date

  var body: some View {
    LazyVStack(alignment: .leading, spacing: Space.l) {
      ForEach(talk.said) { line in
        VStack(alignment: .leading, spacing: Space.hair) {
          Text(verbatim: Self.head(line, now: now)).font(Letters.small)
            .foregroundStyle(Tint.text2)
          Text(verbatim: line.text).exactly().font(Letters.message).foregroundStyle(Tint.ink)
            .textSelection(.enabled)
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine).accessibilityIdentifier("earlier.line")
      }
    }
  }

  /// "You, 3 April"
  static func head(_ line: EarlierTalk.Line, now: Date) -> String {
    let who = line.isOwners ? "You" : "Your earlier assistant"
    return line.at.map { "\(who), \(Words.when(Date(millis: $0), now: now))" } ?? who
  }
}
