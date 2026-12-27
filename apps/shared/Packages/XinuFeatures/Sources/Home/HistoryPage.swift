import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// Every change of a file, or of all files of a voice or a bot: who made it, what it changed, and a way back that shows
/// first what it would do.
struct HistoryPage: View {
  let path: String
  let workspace: Workspace
  let roster: RosterModel
  let stage: Stage
  let go: (Place) -> Void
  @State private var changes: [HomeChange]?
  @State private var problem: String?
  @State private var limit = Self.page
  @State private var open: String?
  @State private var asked: String?
  @State private var isBusy = false
  private static let page = 50
  /// As many as the daemon gives in one answer.
  private static let most = 500

  var body: some View {
    SidePage("What changed", id: "history") {
      LazyVStack(alignment: .leading, spacing: 0) {
        if let changes {
          if changes.isEmpty {
            HeroWords(
              title: Text("Nothing has changed yet"),
              line: Text("Each change stands here with its day, and can be taken back.")
            )
            .frame(maxWidth: .infinity).padding(.horizontal, Space.xl).padding(.top, Space.xxl)
          }
          ForEach(changes) { row($0) }
          if changes.count >= limit, limit < Self.most {
            QuietAction(to: Text("Earlier changes"), id: "history.more") {
              limit = min(limit + Self.page, Self.most)
              Task { await read() }
            }
            .padding(.horizontal, Space.page).padding(.top, Space.m)
          }
        } else if let problem = problem
          ?? (workspace.link.isOutOfReach
            ? "Your Mac cannot be reached, and the history is only there." : nil)
        {
          Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.text2)
            .padding(.horizontal, Space.page)
        } else {
          ProgressView().frame(maxWidth: .infinity).padding(.top, Space.xxl)
        }
      }
      .padding(.top, Space.l)
    } buttons: {
    }
    .rereads(workspace, stage, on: workspace.news.rules) { await read() }
  }

  private func read() async {
    do {
      changes = try await workspace.history(of: path, limit: limit)
      problem = nil
    } catch is CancellationError {} catch { problem = Words.problem(error) }
  }

  @ViewBuilder private func row(_ change: HomeChange) -> some View {
    let isOpen = open == change.id
    VStack(alignment: .leading, spacing: 0) {
      Button {
        open = isOpen ? nil : change.id
        asked = nil
      } label: {
        ListRow(
          Text(verbatim: HomeWords.what(change) { roster.name(of: $0) }),
          line: Text(verbatim: Words.stamp(Date(millis: change.at), now: workspace.now()))
        ) {
          EmptyView()
        } end: {
          Image(systemName: isOpen ? "chevron.down" : "chevron.right").font(Letters.chevron)
            .accessibilityHidden(true)
        }
      }
      .buttonStyle(RowStyle())
      .accessibilityValue(isOpen ? Text("Open") : Text("Closed"))
      .accessibilityIdentifier("history.\(change.commit)")
      if isOpen {
        VStack(alignment: .leading, spacing: Space.m) { details(change) }
          .padding(.horizontal, Space.page).padding(.bottom, Space.l)
      }
    }
  }

  @ViewBuilder private func details(_ change: HomeChange) -> some View {
    if let diff = change.diff {
      FilesDiff(diff: diff, path: path)
    } else {
      Text("This change is too long to be shown here.").font(Letters.second)
        .foregroundStyle(Tint.text2)
    }
    if let stays = HomeWords.stays(change) {
      Text(verbatim: stays).font(Letters.small).foregroundStyle(Tint.text2)
    } else if asked == change.id {
      Text("Taking it back changes this now").font(Letters.second.semibold).foregroundStyle(
        Tint.ink
      )
      .accessibilityAddTraits(.isHeader)
      if let back = change.back {
        FilesDiff(diff: back, path: path).accessibilityIdentifier("history.back")
      } else {
        Text("What it changes is too long to be shown here.").font(Letters.second)
          .foregroundStyle(Tint.text2)
      }
      Acts {
        WordButton("Cancel", id: "history.leave") { asked = nil }
      } main: {
        Pill("Take it back", id: "history.revert") { takeBack(change) }
          .disabled(isBusy || !workspace.link.isLive)
      }
    } else {
      QuietAction(.bringBack, words: "Take it back", id: "history.ask") { asked = change.id }
    }
  }

  private func takeBack(_ change: HomeChange) {
    isBusy = true
    Task {
      do {
        let outcome = try await workspace.takeBack(change)
        (asked, open) = (nil, nil)
        // What gives a bot more holds only after the owner's signature.
        if case .waits = outcome { go(.waiting) }
      } catch { stage.problem = Words.problem(error) }
      // Also after a refusal: the page then says what stands in the way.
      await read()
      isBusy = false
    }
  }
}

/// What came and went, one part for each file. The name stands over it where it is not the one of the page.
struct FilesDiff: View {
  let diff: String
  let path: String

  var body: some View {
    let files = HomeWords.files(diff)
    VStack(alignment: .leading, spacing: Space.s) {
      ForEach(files) { file in
        if file.path != path {
          Text(verbatim: name(file.path)).font(Letters.small).foregroundStyle(Tint.text2)
        }
        DiffView(diff: file.text)
      }
    }
  }

  private func name(_ file: String) -> String {
    file.hasPrefix(path + "/") ? String(file.dropFirst(path.count + 1)) : file
  }
}
