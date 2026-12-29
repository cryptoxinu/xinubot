import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// Whether the Mac is there and well, and the one switch that stops everything.
struct MacPage: View {
  let workspace: Workspace
  let roster: RosterModel
  let stage: Stage
  let go: (Place) -> Void
  @State private var health = Reading<HealthAnswer>()
  @State private var rules = Reading<WaitingChanges>()
  @State private var showsAll = false

  /// On the Mac "This Mac" is the one with this window, and the bots may live on another.
  static let title: LocalizedStringKey = Compat.isPhone ? "Your Mac" : "Your bots’ Mac"

  var body: some View {
    let trouble = LinkWords(workspace)
    SidePage(workspace.hostedBy == nil ? Self.title : "Your bot’s computer", id: "mac") {
      VStack(spacing: Space.l) {
        head(trouble)
        if trouble == nil { DateRows(dates: soon, now: workspace.now(), isSoon: true, go: go) }
        if workspace.auditNote != nil { AuditCard(workspace: workspace) }
        PageCards {
          PageCard(
            "checklist", "Set up",
            line: roster.setUp.next.map { SetUpWords($0, host: workspace.hostedBy).title }
              ?? "Done", id: "mac.setup"
          ) { go(.setUp) }
          PageCard("checkmark.shield", "Rules", line: waiting, id: "mac.waiting") { go(.waiting) }
          PageCard(
            "list.bullet", "What was done",
            line: workspace.hostedBy == nil ? "The log of your Mac" : "The log of your bot",
            id: "mac.log"
          ) {
            go(.log)
          }
          // Power and restarts are for whoever runs the computer.
          if workspace.hostedBy == nil {
            PageCard(
              "powerplug", "Leave it alone", line: "Power, sleep and a restart", id: "mac.host"
            ) { go(.surface(HostSurface.page)) }
          }
          PageCard(
            "iphone", "Devices", line: "Who may read and approve", id: "mac.devices"
          ) { go(.device) }
          if let view = workspace.connection.view {
            PageCard(
              "point.topleft.down.to.point.bottomright.curvepath", "Connection",
              line: WayWords(workspace, view).card, id: "mac.connection"
            ) { go(.connection) }
          }
        }
        if !Compat.isPhone, !workspace.keepsData { OpenDiskNote() }
        if health.value != nil, trouble == nil { parts }
      }
    } buttons: {
      LinkHelp(workspace: workspace, done: {}, update: { go(.update) })
      if workspace.link == .paused {
        Pill("Let them work again", size: .large, id: "mac.resume") {
          Task { await stage.perform(.sign(.owner(OwnerAsk.resume)), card: nil) }
        }
      } else if workspace.link == .live {
        PauseButton(workspace: workspace, stage: stage, id: "mac.pause")
      }
    }
    .rereads(workspace, stage, on: workspace.news.health + workspace.news.rules) {
      async let one: Void = health.read("/health", of: workspace)
      async let two: Void = rules.read("/policy", of: workspace)
      _ = await (one, two)
    }
  }

  private var face: BotFace { roster.pinned.first?.face ?? .app }

  private var waiting: String {
    switch rules.value?.pending.count ?? 0 {
    case 0: "Nothing waits"
    case 1: "1 change waits for you"
    case let count: "\(count) changes wait for you"
    }
  }

  @ViewBuilder private func head(_ trouble: LinkWords?) -> some View {
    if let trouble {
      Hero(
        face, state: workspace.link == .connecting ? .waiting : .asleep,
        title: Text(trouble.title), line: Text(trouble.words))
      if let lastSeen = workspace.lastSeen {
        Text(verbatim: lastSeen).font(Letters.small).foregroundStyle(Tint.text2)
      }
    } else if workspace.link == .paused {
      Hero(
        face, state: .asleep, title: Text("Paused"),
        line: Text("Your bots do nothing until you let them work again.")
      )
      .accessibilityElement(children: .combine).accessibilityIdentifier("mac.paused")
    } else if health.value == nil {
      Hero(
        face, state: .waiting, title: Text(health.problem == nil ? "One moment" : "No answer"),
        line: Text(
          verbatim:
            health.problem
            ?? (workspace.hostedBy == nil ? "Your Mac says how it is." : "Your bot says how it is.")
        ))
    } else if faults.isEmpty {
      Hero(
        face, state: .done, title: Text("Everything works"),
        line: Text(
          Compat.isPhone && workspace.hostedBy == nil
            ? "Your Mac is connected, and what you see here is up to date."
            : "Your bots are connected, and what you see here is up to date."))
    } else if let disk = faults.first(where: { $0.id == "disk" }) {
      Hero(
        face, state: .needs,
        title: Text(workspace.hostedBy == nil ? "Your Mac needs room" : "Your bot needs room"),
        line: Text(verbatim: disk.line ?? ""))
    } else {
      Hero(
        face, state: .needs,
        title: Text(
          faults.contains(where: \.needsMac) && workspace.hostedBy == nil
            ? "Your Mac needs you" : "Something is off"),
        line: Text("The rest works."))
    }
  }

  // MARK: Its parts

  private var lines: [HealthLine] {
    (health.value?.components ?? []).map { HealthLine($0, host: workspace.hostedBy) }
  }
  private var faults: [HealthLine] { lines.filter { !$0.isFine && !$0.isOpen } }

  /// Those that need something within two weeks stand first on the page, the next one on top.
  private var dates: [DateRow] { (health.value?.dates ?? []).sorted { $0.at < $1.at } }
  private var soon: [DateRow] { dates.filter { DateWords.isSoon($0, now: workspace.now()) } }
  private var later: [DateRow] { dates.filter { !DateWords.isSoon($0, now: workspace.now()) } }

  private var parts: some View {
    VStack(alignment: .leading, spacing: 0) {
      group(
        workspace.hostedBy.map { "Needs \($0)" } ?? "Needs you at the Mac",
        faults.filter(\.needsMac), "display")
      group("Off right now", faults.filter { !$0.needsMac }, "exclamationmark.circle")
      group("Not known yet", lines.filter(\.isOpen), "questionmark.circle")
      DateRows(dates: later, now: workspace.now(), isSoon: false, go: go)
      let fine = lines.filter(\.isFine)
      if !fine.isEmpty {
        QuietAction(
          to: Text(showsAll ? "Show less" : "\(fine.count) parts work"), id: "mac.parts"
        ) { withAnimation(Motion.calm(Motion.settle)) { showsAll.toggle() } }
        .padding(.horizontal, Space.page).frame(minHeight: Size.touch)
        if showsAll {
          ForEach(fine) { part in
            StepRow(
              Text(verbatim: part.title), .done, note: part.line.map { Text(verbatim: $0) },
              bot: face
            )
            .padding(.horizontal, Space.page).padding(.vertical, Space.tight)
          }
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  @ViewBuilder private func group(
    _ title: LocalizedStringKey, _ lines: [HealthLine], _ symbol: String
  ) -> some View {
    if !lines.isEmpty {
      GroupLabel(title)
      ForEach(lines) { part in
        ListRow(Text(verbatim: part.title), line: part.line.map { Text(verbatim: $0) }) {
          Tile(symbol)
        }
        .accessibilityElement(children: .combine).accessibilityIdentifier("mac.part.\(part.id)")
      }
    }
  }
}

/// A Mac without FileVault. The bots work as always, and only this app starts from nothing each time.
private struct OpenDiskNote: View {
  var body: some View {
    NoteLine(
      symbol: "lock.open",
      text: Text(
        "The disk of this Mac is not encrypted, so Xinu Bot keeps nothing on it. What you wrote and did not send is gone when the app closes. FileVault, in the settings of this Mac, changes that."
      )
    )
    .padding(.horizontal, Space.page)
    .accessibilityIdentifier("mac.opendisk")
  }
}

/// Stops everything, after one question. The page says "Paused" when the Mac says so, and not before.
struct PauseButton: View {
  let workspace: Workspace
  let stage: Stage
  let id: String
  @State private var isBusy = false
  @State private var isAsking = false

  var body: some View {
    Pill(
      isBusy ? "One moment" : "Pause everything", symbol: "pause", .pale, size: .large, id: id
    ) {
      isAsking = true
    }
    .disabled(isBusy || workspace.link != .live)
    .confirmationDialog("Pause everything?", isPresented: $isAsking, titleVisibility: .visible) {
      Button("Pause everything", role: .destructive) { pause() }
        .accessibilityIdentifier("\(id).yes")
      Button("Cancel", role: .cancel) {}
    } message: {
      Text(
        "Every bot stops at once, also in the middle of a task. They start again when you say so and confirm it."
      )
    }
  }

  private func pause() {
    isBusy = true
    Task {
      do { try await workspace.pause() } catch { stage.problem = Words.problem(error) }
      isBusy = false
    }
  }
}

/// The log of all that was done is not the one that this device knows.
private struct AuditCard: View {
  let workspace: Workspace

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      switch workspace.auditNote {
      case .changed:
        CardHead(
          Text("The log of what was done was changed"),
          line: Text(
            "Entries that this \(Compat.deviceWord) saw before are gone or say something else. If you did not put a backup back, somebody else may have been at your Mac. Pause everything and look."
          ))
        Pill("I have seen this", symbol: Compat.isPhone ? "faceid" : nil, id: "audit.seen") {
          Task { await workspace.dismissAuditNote() }
        }
      case .restored(let lost):
        CardHead(
          Text("Your Mac was put back from a backup"),
          line: Text(
            lost == 1
              ? "1 entry of the log came after that backup and is gone."
              : "\(lost) entries of the log came after that backup and are gone."))
        Pill("Fine", .pale, id: "audit.seen") { Task { await workspace.dismissAuditNote() } }
      case nil: EmptyView()
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(Space.l).ground(.card).padding(.horizontal, Space.l)
    .accessibilityElement(children: .contain).accessibilityIdentifier("audit.note")
  }
}
