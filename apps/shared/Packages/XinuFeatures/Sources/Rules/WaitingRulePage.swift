import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// Changes of the rules that hold only once the owner signed them.
struct WaitingRulePage: View {
  let workspace: Workspace
  let stage: Stage
  let go: (Place) -> Void
  @State private var rules = Reading<WaitingChanges>()

  var body: some View {
    SidePage("Rules", id: "waiting") {
      VStack(spacing: Space.ten) {
        if let value = rules.value {
          if value.pending.isEmpty {
            Hero(
              .app, state: .done, title: Text("Nothing waits"),
              line: Text("When a rule is to change, it waits here for you."))
          }
          ForEach(value.pending) { change in
            ChangeCard(
              change: change, version: value.policyVersion, workspace: workspace, stage: stage
            ) { await read() }
          }
        } else if let problem = rules.problem {
          Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.text2)
        } else {
          ComingRows("Your rules are on their way")
        }
      }
      .padding(.horizontal, Space.l).padding(.top, Space.l)
    } buttons: {
      Pill("Share a folder", .pale, size: .large, id: "waiting.folder") { go(.folder) }
    }
    .rereads(workspace, stage, on: workspace.news.rules) { await read() }
  }

  private func read() async { await rules.read("/policy", of: workspace) }
}

private struct ChangeCard: View {
  let change: WaitingChanges.Change
  let version: Int
  let workspace: Workspace
  let stage: Stage
  let done: () async -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      TileRow(
        change.folder == nil ? "checkmark.shield" : "folder",
        title: Text(MarkedText.attributed(OwnerWords.lines(change).joined(separator: "\n"))),
        line: Text(
          change.fromDisk
            ? "Changed in a file on your Mac. Waits for your OK." : "Waits for your OK."))
      Acts {
        WordButton("Decline", .quiet, id: "change.drop") {
          Task {
            do {
              try await workspace.decline(change: change.pendingId)
              await done()
            } catch { stage.problem = Words.problem(error) }
          }
        }
      } main: {
        if let ask = OwnerAsk.confirm(change, version: version) {
          Pill("Look at it", id: "change.sign") {
            Task { await stage.perform(.sign(.owner(ask)), card: nil) }
          }
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(Space.l).ground(.card)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("change.\(change.pendingId)")
  }
}

/// One folder of the Mac that the bots may use, said as a sentence.
struct FolderPage: View {
  let workspace: Workspace
  let stage: Stage
  @State private var path = ""
  @State private var mayWrite = false
  @State private var space: Slug = "personal"
  @State private var isBusy = false
  @State private var staged: String?
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    SidePage("A folder", id: "folder") {
      VStack(alignment: .leading, spacing: Space.xl) {
        HeroWords(
          title: Text("Which folder may they use?"),
          line: Text("They see nothing on your Mac but the folders you share.")
        )
        .frame(maxWidth: .infinity)
        VStack(alignment: .leading, spacing: Space.s) {
          TextField("/Users/me/Documents/Taxes", text: $path).plainEntry().font(Letters.message)
            .entryLook().accessibilityLabel("The folder on your Mac")
            .accessibilityIdentifier("folder.path")
          Text(
            "Its whole path. On your Mac, hold Option and choose Copy as Pathname in the Finder."
          )
          .font(Letters.small).foregroundStyle(Tint.text2)
        }
        Sentence {
          Text("My bots may")
          InlinePill(mayWrite ? "read and change" : "only read", id: "folder.access") {
            Button("only read") { mayWrite = false }
            Button("read and change") { mayWrite = true }
          }
          Text("it, for")
          InlinePill(Words.space(space), id: "folder.space") {
            ForEach(SignInFlow.allSpaces, id: \.self) { slug in
              Button(Words.space(slug)) { space = slug }
            }
          }
        }
        .font(Letters.lead).foregroundStyle(Tint.ink)
      }
      .padding(.horizontal, Space.page).padding(.top, Space.l)
    } buttons: {
      Pill("Share it", size: .large, id: "folder.share") {
        isBusy = true
        Task {
          await share()
          isBusy = false
        }
      }
      .disabled(
        isBusy || !path.trimmingCharacters(in: .whitespaces).hasPrefix("/")
          || !workspace.link.isLive)
    }
    .rereads(workspace, stage) {
      // It was signed, or put away: either way it waits no longer.
      guard let staged, let rules: WaitingChanges = try? await workspace.load("/policy") else {
        return
      }
      guard self.staged == staged, !rules.pending.contains(where: { $0.pendingId == staged })
      else { return }
      // A second look before this page is gone would take the page behind it too.
      self.staged = nil
      dismiss()
    }
  }

  private func share() async {
    let path = path.trimmingCharacters(in: .whitespaces)
    let name = path.split(separator: "/").last.map(String.init) ?? path
    do {
      let answer = try await workspace.stage([
        .object([
          "kind": .string("folder"), "path": .string(path), "label": .string(name),
          "access": .string(mayWrite ? "write" : "read"), "space": .string(space),
        ])
      ])
      let rules: WaitingChanges = try await workspace.load("/policy")
      guard let change = rules.pending.first(where: { $0.pendingId == answer.pendingId }),
        let ask = OwnerAsk.confirm(change, version: rules.policyVersion)
      else { throw DaemonError.unreadable }
      staged = answer.pendingId
      await stage.perform(.sign(.owner(ask)), card: nil)
    } catch { stage.problem = Words.problem(error) }
  }
}
