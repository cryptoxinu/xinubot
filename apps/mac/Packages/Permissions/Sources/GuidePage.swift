import Look
import SwiftUI

/// The page of the window "Permissions": the next thing on a card with the one black button, the rest as quiet rows.
public struct GuidePage: View {
  let guide: GuideModel
  let isStopped: Bool
  let stop: () -> Void

  /// `stop` is the Stop of this app, which needs no daemon.
  public init(_ guide: GuideModel, isStopped: Bool, stop: @escaping () -> Void) {
    self.guide = guide
    self.isStopped = isStopped
    self.stop = stop
  }

  public var body: some View {
    VStack(alignment: .leading, spacing: Space.xl) {
      head
      if guide.restart != .none { RestartCard(guide: guide, isStopped: isStopped) }
      VStack(spacing: Space.m) {
        ForEach(guide.lines) { GuideRow(guide: guide, line: $0, isNext: $0.id == guide.next) }
      }
      Stops(isStopped: isStopped, stop: stop)
    }
    .padding(Space.xl)
    .frame(maxWidth: Size.macSheet)
    .frame(maxWidth: .infinity)
  }

  private var head: some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      Text("Permissions").titleLetters().foregroundStyle(Tint.ink)
        .accessibilityAddTraits(.isHeader)
      Text("macOS asks for each of these itself. Allow what you want; the rest works without it.")
        .font(Letters.second).foregroundStyle(Tint.text2)
      if !guide.lines.isEmpty {
        Text("\(guide.allowed) of \(guide.lines.count) allowed").font(Letters.second.semibold)
          .foregroundStyle(Tint.ink).monospacedDigit().padding(.top, Space.xs)
          .accessibilityIdentifier("guide.count")
      }
      if let fault = guide.fault {
        Text(verbatim: fault).font(Letters.second).foregroundStyle(Tint.danger)
      }
    }
    .fixedSize(horizontal: false, vertical: true)
  }
}

private struct GuideRow: View {
  let guide: GuideModel
  let line: GuideLine
  let isNext: Bool

  var body: some View {
    HStack(alignment: .top, spacing: Space.card) {
      Tile(line.row.symbol)
      VStack(alignment: .leading, spacing: Space.xs) {
        Text(verbatim: line.row.title).font(Letters.row).foregroundStyle(Tint.ink)
        Group {
          Text(verbatim: line.row.why)
          if !line.isDone {
            Text("Without it: \(line.row.without)")
            if let note { note.foregroundStyle(Tint.ink) }
          }
        }
        .font(Letters.second).foregroundStyle(Tint.text2)
        .fixedSize(horizontal: false, vertical: true)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .accessibilityElement(children: .combine)
      button
    }
    .padding(Space.l)
    .background { if isNext { Color.clear.ground(.card) } }
  }

  /// What to do in System Settings, or what is not known.
  private var note: Text? {
    guard let place = line.row.settings else { return nil }
    switch line.act {
    case .settings where line.row.manual:
      return Text("macOS has no question for this one. Switch Xinu Host on in \(place).")
    case .settings where line.row.needsRestart:
      return Text("macOS was asked. It is on once Xinu Host is switched on in \(place).")
    case .settings: return Text("It was refused. You can change it in \(place).")
    case .ask where line.state == .unknown: return Text("Whether it is on cannot be read now.")
    case .none, .ask, .turnOn, .wait: return nil
    }
  }

  @ViewBuilder private var button: some View {
    let id = "guide.\(line.id)"
    switch line.act {
    case .none:
      VStack(alignment: .trailing, spacing: Space.xs) {
        Label("Allowed", systemImage: "checkmark").font(Letters.second).foregroundStyle(Tint.text2)
        if line.isOn == true {
          // A question comes first where the next loss would be for good.
          WordButton(line.id == PermissionRow.backup.id ? "Turn off…" : "Turn off", id: "\(id).off")
          {
            Task { await guide.turnOff(line.id) }
          }
        }
      }
    case .wait: Text("Waiting").font(Letters.second).foregroundStyle(Tint.text2)
    case .ask: pill(line.id == PermissionRow.login.id ? "Turn on" : "Allow", id)
    case .settings: pill("Open Settings", id)
    case .turnOn: pill("Turn on", id)
    }
  }

  private func pill(_ title: LocalizedStringKey, _ id: String) -> some View {
    Pill(title, isNext ? .main : .pale, id: id) { Task { await guide.press(line.id) } }
      .accessibilityLabel(Text("\(Text(title)), \(Text(verbatim: line.row.title))"))
  }
}

private struct RestartCard: View {
  let guide: GuideModel
  let isStopped: Bool

  var body: some View {
    switch guide.restart {
    case .none: EmptyView()
    case .took(let times, let seconds):
      Text(
        "Xinu Host started again \(times == 1 ? "once" : "\(times) times"). It took \(seconds) \(seconds == 1 ? "second" : "seconds")."
      )
      .font(Letters.second).foregroundStyle(Tint.text2).accessibilityIdentifier("guide.took")
    case .offered, .failed, .byHand, .going:
      VStack(alignment: .leading, spacing: Space.l) {
        TileRow(isStopped ? "stop.fill" : "arrow.clockwise", title: title, line: line)
        if guide.restart == .offered || guide.restart == .failed, !isStopped {
          Acts {
            EmptyView()
          } main: {
            Pill(guide.restart == .failed ? "Try again" : "Start again", id: "guide.restart") {
              Task { await guide.startAgain() }
            }
          }
        }
      }
      .padding(Space.l).ground(.card)
    }
  }

  private var title: Text {
    if isStopped { return Text("You stopped Xinu Bot") }
    return switch guide.restart {
    case .going: Text("Xinu Host starts again")
    case .failed: Text("Xinu Host did not start again")
    default: Text("Xinu Host has to start again")
    }
  }
  private var line: Text {
    if isStopped { return Text("Nothing starts by itself. Start it from the menu.") }
    return switch guide.restart {
    case .going: Text("This window comes back by itself. What bots were doing waits, then goes on.")
    case .failed:
      Text(
        "It is still needed for the pointer and the screen. Try again, or quit Xinu Host from the menu and open it again."
      )
    case .byHand:
      Text(
        "macOS lets it use the pointer and the screen only then. Quit it from the menu and open it again."
      )
    default:
      Text(
        "macOS lets it use the pointer and the screen only then. What bots are doing waits, then goes on."
      )
    }
  }
}

/// The three stops, told apart where the owner gives rights away.
private struct Stops: View {
  let isStopped: Bool
  let stop: () -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      Text("Three ways to stop").font(Letters.second.semibold).foregroundStyle(Tint.ink)
        .accessibilityAddTraits(.isHeader)
      Facts {
        FactRow(Text("One answer")) { Text("The square where you write to a bot.") }
        FactRow(Text("One job")) { Text("“Stop” on the card of the job.") }
        FactRow(Text("Everything")) {
          Text(
            "Here, or in the menu. All work ends at once, also while Xinu Host starts again, and nothing comes back by itself. Your permissions stay."
          )
        }
      }
      if isStopped {
        Text("Xinu Bot is stopped. Start it from the menu.").font(Letters.second.medium)
          .foregroundStyle(Tint.ink)
      } else {
        Pill("Stop everything", .danger, id: "guide.stop", action: stop)
      }
    }
    .padding(.horizontal, Space.l)
  }
}
