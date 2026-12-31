import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync
import XinuVerify

/// What the bots may do without asking, each with a way to take it back, and changes of the rules that hold only once
/// the owner signed them.
struct WaitingRulePage: View {
  let workspace: Workspace
  let bots: [BotFace]
  let stage: Stage
  let go: (Place) -> Void
  @State private var rules = Reading<WaitingChanges>()

  var body: some View {
    SidePage("Rules", id: "waiting") {
      VStack(spacing: Space.ten) {
        if let value = rules.value {
          ForEach(value.pending) { change in
            ChangeCard(
              change: change, version: value.policyVersion, workspace: workspace, stage: stage
            ) { await read() }
          }
        }
        if !standing.isEmpty {
          GroupLabel("May do without asking").padding(.horizontal, -Space.page + Space.xs)
          Permissions(
            grants: standing, taken: workspace.takenBack, bots: bots,
            isLive: workspace.link.isLive, now: workspace.now()
          ) { grant in
            Task {
              do { try await workspace.takeBack(grant) } catch {
                stage.problem = Words.problem(error)
              }
            }
          }
        }
        rest
      }
      .padding(.horizontal, Space.l).padding(.top, Space.l)
    } buttons: {
      Pill("Share a folder", .pale, size: .large, id: "waiting.folder") { go(.folder) }
    }
    .rereads(workspace, stage, on: workspace.news.rules) { await read() }
    // Also without the Mac: what it said last is enough to take something back.
    .task { try? await workspace.readPermissions() }
  }

  /// Newest first.
  private var standing: [StandingGrants.Grant] {
    let now = workspace.now().millis
    return (workspace.permissions?.grants ?? []).filter { !$0.hasEnded(at: now) }.reversed()
  }

  /// In place of the changes that wait, when there is none to show.
  @ViewBuilder private var rest: some View {
    if let value = rules.value {
      if value.pending.isEmpty, standing.isEmpty {
        Hero(
          .app, state: .done, title: Text("Nothing waits"),
          line: Text(
            "No bot has a standing permission. When you allow something for longer, you can take it back here."
          ))
      }
    } else if let problem = rules.problem {
      Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.text2)
    } else if !workspace.link.isLive {
      Text("Your Mac cannot be reached. Changes that wait for your OK show up when it is back.")
        .font(Letters.second).foregroundStyle(Tint.text2).multilineTextAlignment(.center)
        .padding(.horizontal, Space.l).padding(.top, Space.s)
        .accessibilityIdentifier("waiting.offline")
    } else {
      ComingRows("Your rules are on their way")
    }
  }

  private func read() async {
    async let one: Void = rules.read("/policy", of: workspace)
    async let two: Void? = try? workspace.readPermissions()
    _ = await (one, two)
  }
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
        title: Text(
          address: MarkedText.attributed(OwnerWords.lines(change).joined(separator: "\n"))),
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
        Pill("Look at it", id: "change.sign") {
          let ask = OwnerAsk.confirm(change, version: version)
          Task { await stage.perform(.sign(.owner(ask)), card: nil) }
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
  @State private var choices: [FolderInfo] = []
  private var selected: FolderInfo? {
    let name = path.trimmingCharacters(in: .whitespaces)
    let found = choices.filter {
      $0.path == name
        || ($0.path as NSString).lastPathComponent.localizedCaseInsensitiveCompare(name)
          == .orderedSame
    }
    return found.count == 1 ? found.first : nil
  }
  @State private var space: Slug = "personal"
  @State private var isBusy = false
  @State private var staged: String?
  @Environment(\.leave) private var leave

  var body: some View {
    SidePage("A folder", id: "folder") {
      VStack(alignment: .leading, spacing: Space.xl) {
        HeroWords(
          title: Text("Which folder may they use?"),
          line: Text("They see nothing on your Mac but the folders you share.")
        )
        .frame(maxWidth: .infinity)
        VStack(alignment: .leading, spacing: Space.s) {
          ForEach(choices, id: \.folderId) { choice in
            Button {
              path = choice.path
              if choice.access != .write { mayWrite = false }
            } label: {
              Label(
                choice.path, systemImage: selected == choice ? "checkmark.circle.fill" : "folder"
              )
              .font(Letters.message).fixedSize(horizontal: false, vertical: true)
            }
          }
          TextField("Folder name or full path", text: $path).plainEntry().font(Letters.message)
            .entryLook().accessibilityLabel("The folder on your Mac")
            .accessibilityIdentifier("folder.path")
          Text(
            "Choose a folder in Xinu Host under Permissions. Then tap it here or say its name."
          )
          .font(Letters.small).foregroundStyle(Tint.text2)
        }
        Sentence {
          Text("My bots may")
          InlinePill(mayWrite ? "read and change" : "only read", id: "folder.access") {
            Button("only read") { mayWrite = false }
            Button("read and change") { mayWrite = true }.disabled(selected?.access == .read)
          }
          Text("it, for")
          InlinePill(Words.space(space), id: "folder.space") {
            ForEach(SignInFlow.usualSpaces, id: \.self) { slug in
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
        isBusy || (selected == nil && !path.trimmingCharacters(in: .whitespaces).hasPrefix("/"))
          || (mayWrite && selected?.access == .read)
          || !workspace.link.isLive)
    }
    .rereads(workspace, stage) {
      if staged == nil {
        do {
          choices = try await workspace.load("/folders", as: FolderFilesPage.self).choices ?? []
        } catch {
          choices = []
          stage.problem = Words.problem(error)
        }
      }
      // It was signed, or put away: either way it waits no longer.
      guard let staged, let rules: WaitingChanges = try? await workspace.load("/policy") else {
        return
      }
      guard self.staged == staged, !rules.pending.contains(where: { $0.pendingId == staged })
      else { return }
      // A second look before this page is gone would take the page behind it too.
      self.staged = nil
      leave()
    }
  }

  private func share() async {
    let path = selected?.path ?? path.trimmingCharacters(in: .whitespaces)
    let name = path.split(separator: "/").last.map(String.init) ?? path
    do {
      var item: JSONObject = [
        "kind": .string("folder"), "path": .string(path), "label": .string(name),
        "access": .string(mayWrite ? "write" : "read"), "space": .string(space),
      ]
      if let selected { item["hostChoice"] = .string(selected.folderId) }
      let ask = try await OwnerAsk.folder(item, workspace)
      staged = ask.change
      await stage.perform(.sign(.owner(ask.body)), card: nil)
    } catch { stage.problem = Words.problem(error) }
  }
}
