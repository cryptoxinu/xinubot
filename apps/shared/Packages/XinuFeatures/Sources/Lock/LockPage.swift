import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// The lock of the app and its few settings. Each of them is signed, for whoever holds the phone could change them.
enum LockSurface: Surface {
  static let id = "app_lock"
  static let opensAsPage = true
  static var page: SurfaceRoute { SurfaceRoute(surface: id) }

  @ViewBuilder static func screen(
    _ parameters: [String: String], _ context: SurfaceContext
  ) -> some View {
    if let workspace = context.stage.host as? Workspace {
      LockPage(workspace: workspace, stage: context.stage)
    }
  }
}

struct LockPage: View {
  let workspace: Workspace
  let stage: Stage
  @State private var lock: LockAnswer?
  @State private var problem: String?
  @State private var isBusy = false

  var body: some View {
    SidePage("Lock", id: "app_lock") {
      VStack(alignment: .leading, spacing: 0) {
        head
        if let problem {
          note(problem, Tint.danger).accessibilityIdentifier("app_lock.problem")
        }
        if let hint, lock != nil { note(hint, Tint.text2) }
        if let lock {
          if lock.isOn { settings(lock) }
          pages(lock)
          if lock.isOn { closed(lock) }
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    } buttons: {
      if let lock {
        Pill(
          lock.isOn ? "Turn the lock off" : "Turn the lock on", lock.isOn ? .pale : .main,
          size: .large, id: "app_lock.switch"
        ) { set(.enabled(!lock.isOn)) }
        .disabled(!canChange)
      }
    }
    .rereads(workspace, stage) { await read() }
  }

  @ViewBuilder private var head: some View {
    if let trouble = LinkWords(workspace) {
      Hero(.app, state: .asleep, title: Text(trouble.title), line: Text(trouble.words))
    } else if let lock {
      Hero(
        .app, state: .idle, title: Text(lock.isOn ? "Only you give orders" : "The lock is off"),
        line: Text(
          lock.isOn
            ? "Open the app with \(opener), and what you ask is simply done. What comes in while it is closed waits until you say that it was you."
            : "With the lock you open the app with \(opener), and what you ask after that is simply done. What comes in while it is closed waits for you."
        ))
    } else {
      Hero(
        .app, state: .waiting, title: Text(problem == nil ? "One moment" : "No answer"),
        line: Text("Your Mac says how the lock is set."))
    }
  }

  private var opener: String { "\(LockWords.look) or a PIN" }

  // MARK: Its settings

  private func settings(_ lock: LockAnswer) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Sentence {
        Text("It closes when you leave it, or do nothing in it for").font(Letters.message)
        InlinePill("\(LockWords.idle(lock.idleMinutes))", id: "app_lock.idle") {
          Picker("How long", selection: idle(lock)) {
            ForEach(LockWords.idles(with: lock.idleMinutes), id: \.self) {
              Text(verbatim: LockWords.idle($0)).tag($0)
            }
          }
          .pickerStyle(.inline)
        }
        .disabled(!canChange)
      }
      // It moves once the owner has signed, and stays where it is until then.
      Toggle(isOn: Binding(get: { lock.pausesStanding }, set: { set(.pauseRoutines($0)) })) {
        VStack(alignment: .leading, spacing: Space.hair) {
          Text("Pause routines while it is closed").font(Letters.message.medium)
          Text("Reminders and alarms still ring.").font(Letters.second)
            .foregroundStyle(Tint.text2)
        }
      }
      .disabled(!canChange).frame(minHeight: Size.touch)
      .accessibilityIdentifier("app_lock.pauses")
    }
    .padding(.horizontal, Space.page).padding(.top, Space.xl)
  }

  private func idle(_ lock: LockAnswer) -> Binding<Int> {
    Binding(get: { lock.idleMinutes }, set: { set(.idle($0)) })
  }

  private func pages(_ lock: LockAnswer) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      if lock.isOn {
        row(
          "PIN", symbol: "number", line: pin(lock), end: lock.hasPin ? "Change" : "Set",
          PinSurface.page)
        row(
          "What waits for you", symbol: "clock",
          line: "Asked for while the app was closed", ClosedRequestsSurface.page)
      }
      row(
        "Who tried", symbol: "person.crop.circle.badge.questionmark",
        line: "Wrong PINs, strangers, and what was not you", AttemptsSurface.page)
    }
    .padding(.top, Space.l)
  }

  private func pin(_ lock: LockAnswer) -> String {
    if lock.pinRests { return "It rests. Open the app with \(LockWords.look) to wake it" }
    return lock.hasPin
      ? "It opens the app when \(LockWords.look) does not"
      : "For when \(LockWords.look) does not help"
  }

  private func row(
    _ title: LocalizedStringKey, symbol: String, line: String, end: LocalizedStringKey? = nil,
    _ route: SurfaceRoute
  ) -> some View {
    Button {
      Task { await stage.perform(.open(surface: route.surface, route.parameters), card: nil) }
    } label: {
      ListRow(Text(title), line: Text(verbatim: line)) {
        Tile(symbol)
      } end: {
        if let end { Text(end) }
      }
      .multilineTextAlignment(.leading)
    }
    .buttonStyle(RowStyle()).accessibilityIdentifier("app_lock.open.\(route.surface)")
  }

  /// The Mac says both lists, for only it knows what it does.
  @ViewBuilder private func closed(_ lock: LockAnswer) -> some View {
    list("Goes on while the app is closed", lock.goesOn)
    list("Is always answered", lock.harmless)
  }

  @ViewBuilder private func list(_ title: LocalizedStringKey, _ lines: [String]) -> some View {
    if !lines.isEmpty {
      GroupLabel(title)
      VStack(alignment: .leading, spacing: Space.s) {
        ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
          HStack(alignment: .firstTextBaseline, spacing: Space.s) {
            Image(systemName: "checkmark").font(Letters.chevron).accessibilityHidden(true)
            Text(MarkedText.attributed(line)).exactly()
              .fixedSize(horizontal: false, vertical: true)
          }
          .font(Letters.second).foregroundStyle(Tint.text2)
          .accessibilityElement(children: .combine)
        }
      }
      .padding(.horizontal, Space.page)
    }
  }

  private func note(_ words: String, _ tint: Color) -> some View {
    Text(verbatim: words).font(Letters.second).foregroundStyle(tint)
      .fixedSize(horizontal: false, vertical: true)
      .padding(.horizontal, Space.page).padding(.top, Space.m)
  }

  // MARK: Acting

  private var canChange: Bool { workspace.canApprove && workspace.link.isLive && !isBusy }
  private var hint: String? { workspace.approving.hint.map { String(localized: $0) } }

  private func read() async {
    do {
      lock = try await workspace.readLock()
      problem = nil
    } catch is CancellationError {} catch { problem = Words.problem(error) }
  }

  private func set(_ change: LockChange) {
    guard lock != nil, canChange else { return }
    isBusy = true
    let reason: String
    switch change {
    case .enabled(let on): reason = on ? "Turn the lock on" : "Turn the lock off"
    case .idle, .pauseRoutines: reason = "Change the lock"
    }
    Task {
      defer { isBusy = false }
      do {
        self.lock = try await workspace.setLock(change, reason: reason)
        problem = nil
      } catch WorkspaceError.notSigned {
        // A closed Face ID changes nothing.
      } catch WorkspaceError.askedNoLonger {
        await read()
        problem = "The settings changed on another device. Check them and try again."
      } catch { problem = Words.problem(error) }
    }
  }
}
