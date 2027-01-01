import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// Everything that is not a bot, one card each. A lane that brings a page of its own adds its card here.
struct YouPage: View {
  let workspace: Workspace
  let roster: RosterModel
  let go: (Place) -> Void
  @State private var restore: RestoreView?
  @State private var hasComputers = false
  @State private var calls: CallsView?
  @State private var update: UpdateStatus?
  @State private var export: ExportState?
  @Environment(\.isTryOut) private var isTryOut

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: Space.page) {
        Text("You").titleLetters().foregroundStyle(Tint.ink).accessibilityAddTraits(.isHeader)
          .padding(.horizontal, Space.page)
        PageCards {
          PageCard("tray", "Needs you", line: needs, id: "you.needs") {
            go(.inbox)
          } mark: {
            AvatarStack(bots: roster.needing, size: Size.Avatar.sentence)
          }
          if let restore, restore.paused || restore.left > 0 {
            PageCard(
              "clock.arrow.circlepath", "\(PutBackWords.cardTitle(restore.kind))",
              line: PutBackWords.card(restore), id: "you.put_back"
            ) { go(.surface(SurfaceRoute(surface: PutBackSurface.id))) }
          }
          if let next = roster.setUp.next, roster.setUp.isUnfinished {
            PageCard(
              "checklist", "Set up", line: SetUpWords(next, host: workspace.hostedBy).title,
              id: "you.setup"
            ) { go(.setUp) }
          }
          PageCard(
            "book", "What it knows", line: "About you, and who may know it", id: "you.memory"
          ) { go(.memory(nil)) }
          PageCard(
            "doc.text", "Library", line: "Files, notes and tasks by bot or space", id: "you.library"
          ) { go(.library(nil)) }
          PageCard(
            "chart.bar", "Company figures", line: "Review the figures your bots can quote",
            id: "you.figures"
          ) { go(.surface(SurfaceRoute(surface: MetricApprovalSurface.id))) }
          PageCard(TrackerPlaces.symbol, "Trackers", line: TrackerPlaces.card, id: "you.trackers") {
            go(.surface(TrackersSurface.route()))
          }
          PageCard("repeat", "Routines", line: RoutineWords.card, id: "you.routines") {
            go(.surface(RoutinesSurface.route()))
          }
          PageCard(
            "clock", "Your hours", line: "What morning and evening mean for reminders",
            id: "you.day_hours"
          ) { go(.surface(SurfaceRoute(surface: DayHoursSurface.id))) }
          PageCard(
            "eye", "What your bots notice", line: "Bills, promises and who waits for you",
            id: "you.noticing"
          ) { go(.surface(SurfaceRoute(surface: NoticingSurface.id))) }
          PageCard(SystemWords.symbol, "Systems", line: SystemWords.card, id: "you.systems") {
            go(.surface(SystemsSurface.route()))
          }
          PageCard("lightbulb", "Ideas", line: IdeaWords.card, id: "you.ideas") {
            go(.surface(IdeasSurface.route()))
          }
          PageCard(
            "dollarsign.circle", "Models", line: "Who answers, and what it costs", id: "you.models"
          ) {
            go(.models)
          }
          PageCard(
            "lock", "Vault", line: VaultWords.summary(workspace.secrets.content), id: "you.vault"
          ) { go(.vault) }
          if !isTryOut, let lock = workspace.lock?.known {
            PageCard(
              "checkmark.shield", "Lock",
              line: LockWords.card(isOn: lock.isOn, hasPin: lock.hasPin), id: "you.lock"
            ) {
              go(.surface(LockSurface.page))
            }
          }
          PageCard(
            "hand.raised", "What bots may do", line: access, id: "you.access"
          ) { go(.access(nil)) }
          if !isTryOut {
            PageCard(
              "arrow.down.circle", "Update",
              line: UpdateLook.waits(update)
                ?? (Compat.isPhone ? "The version on your Mac" : "The version on your bots’ Mac"),
              id: "you.update"
            ) {
              go(.update)
            } mark: {
              // The line says it in words, so the dot is not read out.
              if UpdateLook.waits(update) != nil {
                Circle().fill(Tint.ink).frame(width: Size.House.dot, height: Size.House.dot)
                  .accessibilityHidden(true)
              }
            }
            PageCard("link", "Connections", line: "What your bots may read", id: "you.connections")
            {
              go(.surface(SurfaceRoute(surface: ConnectionsSurface.id)))
            }
            PageCard(
              "puzzlepiece.extension", "\(PlugInWords.title)", line: PlugInWords.card,
              id: "you.plug_ins"
            ) { go(.surface(PlugInsSurface.route())) }
          }
          PageCard("lightbulb", "Wishes", line: "What no bot can do yet", id: "you.wishes") {
            go(.surface(SurfaceRoute(surface: WishesSurface.id)))
          }
          if !isTryOut {
            PageCard(
              "text.quote", "Meetings", line: "Notes of what was said", id: "you.meetings"
            ) { go(.surface(MeetingsSurface.route())) }
          }
          if hasComputers, !isTryOut {
            PageCard(
              "cursorarrow", "Computers", line: "What your bots do there", id: "you.computers"
            ) { go(.surface(SurfaceRoute(surface: ComputersSurface.id))) }
          }
          // While calls are switched off on the Mac there is nothing behind it.
          if let calls, CallWords.hasPage(calls), !isTryOut {
            PageCard("phone", "Calls", line: CallWords.card(calls), id: "you.calls") {
              go(.surface(SurfaceRoute(surface: CallsSurface.id)))
            }
          }
          if !isTryOut {
            PageCard(
              "shippingbox", "Export", line: ExportWords.card(export), id: "you.export"
            ) { go(.export) }
          }
          PageCard(
            "hand.raised", "Without asking", line: "What your bots may do alone", id: "you.mandates"
          ) { go(.mandates) }
          if let host = workspace.hostedBy, !isTryOut {
            PageCard(
              "person.2", "Whose computer", line: "\(host) runs it", id: "you.hosted"
            ) { go(.surface(HostedSurface.page)) }
          }
          if !isTryOut {
            PageCard("heart", "From your phone", line: fromPhone, id: "you.from_phone") {
              go(.fromPhone)
            }
            PageCard(
              Compat.isPhone ? "display" : "network", MacPage.title, line: mac, id: "you.mac"
            ) { go(.mac) }
            if workspace.nearMe.isPossible {
              PageCard(
                "location", "Near me", line: NearMeWords(workspace.nearMe).card, id: "you.near_me"
              ) { go(.nearMe) }
            }
            PageCard(
              Compat.isPhone ? "faceid" : "touchid", "This \(Compat.deviceWord)",
              line: String(localized: workspace.approving.short),
              id: "you.device"
            ) { go(.device) }
          }
        }
      }
      .padding(.top, Compat.isPhone ? Space.xxl : Size.Mac.pageTop).padding(.bottom, Space.xl)
      .pageWidth()
    }
    .task(id: workspace.link) {
      hasComputers = false
      if workspace.link.isLive, let computers = try? await workspace.computers() {
        hasComputers = !computers.isEmpty
      }
    }
    .task(id: workspace.link) {
      if let now = try? await workspace.callsView() { calls = now }
    }
    .task(id: workspace.link) {
      if let now = try? await workspace.restore() { restore = now }
      if let now = try? await workspace.updateStatus() { update = now }
    }
    .task(id: Exports(isLive: workspace.link.isLive, news: workspace.news.exports)) {
      if let all = try? await workspace.exports() { export = all.first(where: \.isOpen) }
    }
    .accessibilityIdentifier("you")
    .task(id: workspace.link.isLive) { await roster.access.load() }
  }

  private struct Exports: Equatable {
    let isLive: Bool
    let news: Int
  }

  private var access: String {
    if roster.access.isOutOfReach { return "Not known right now" }
    if roster.access.rules == nil { return "One moment" }
    if roster.access.isFull(nil) { return "Full access" }
    return roster.access.hasChosen ? "They ask first" : "Not chosen yet"
  }

  private var needs: String {
    switch roster.needsCount {
    case 0: workspace.newDevices.isEmpty ? "Nothing waits" : "A new device was added"
    case 1: "1 thing waits"
    case let count: "\(count) things wait"
    }
  }

  private var fromPhone: String {
    guard workspace.healthDays.state != nil else { return "Not known yet" }
    return workspace.healthDays.isOn ? "Numbers a day from Health" : "Nothing yet"
  }

  private var mac: String {
    switch workspace.link {
    case .live: "Connected"
    case .connecting: "Connecting"
    case .paused: "Paused"
    case .tooOld, .updateWaits, .noticeWaits, .clock, .notVerified, .notListed, .revoked:
      "Needs a look"
    case .noInternet, .signInPage, .unreachable, .hostSilent, .daemonDown: "Not connected"
    }
  }
}
