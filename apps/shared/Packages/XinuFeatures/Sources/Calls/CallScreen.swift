import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// Finds the talk of this call, which goes on while the owner looks at another page.
struct CallScreen: View {
  let id: ActionId
  let workspace: Workspace
  let stage: Stage
  @Environment(\.talkGear) private var gear

  var body: some View {
    CallView(
      talk: stage.lasting("call-\(id)") { CallTalk(id, host: workspace, gear: gear?.call) },
      workspace: workspace, stage: stage)
  }
}

/// A call as it runs, line by line, and what came of it once it is over.
struct CallView: View {
  let talk: CallTalk
  let workspace: Workspace
  let stage: Stage
  @State private var words = ""
  @Environment(Desk.self) private var desk: Desk?
  @Environment(\.leavesPage) private var leavesPage
  @Environment(\.dismiss) private var dismiss
  @Environment(\.dynamicTypeSize) private var textSize

  private var command: CallCommand { .shared }

  var body: some View {
    Group {
      if let stand = talk.stand(isLinked: workspace.link.isLive) {
        if stand.call.step == .over {
          over(stand)
        } else if [.checking, .calling].contains(stand.call.step) {
          running(stand)
        } else {
          waits(stand.call)
        }
      } else if talk.isLoaded {
        Hero(
          .app, state: .asleep, title: Text("This call is not here"),
          line: Text("It was removed, or this \(Compat.deviceWord) does not have it yet.")
        )
        .frame(maxHeight: .infinity)
      } else {
        ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
      }
    }
    .safeAreaInset(edge: .top, spacing: 0) { header }
    .background(Tint.canvas)
    // Whoever reads along touches nothing.
    .staysOpen(workspace, while: talk.isLive)
    .onAppear { talk.begin() }
    .onDisappear { talk.leave() }
    .onChange(of: talk.call?.live != nil, initial: true) { obey() }
    .onChange(of: command.wish?.at) { obey() }
    .followsCall(talk.record, stage: stage)
    .accessibilityElement(children: .contain).accessibilityIdentifier("call")
  }

  // MARK: The parts

  private var header: some View {
    HeaderBar {
      RoundButton(
        Compat.isPhone ? "Back" : "Close", Compat.isPhone ? "chevron.left" : "xmark",
        id: "header.back", action: leave)
      TitlePill(talk.call?.way == .in ? "Your call" : "Call")
    } trailing: {
      if let stand = talk.stand(isLinked: true), stand.isLive, stand.speaker == .bot,
        !stand.ringsPhone, stand.canHear
      {
        MoreMenu(id: "call.menu") {
          Button("Ring my phone instead", systemImage: "phone") { act(.ring) }
            .disabled(!workspace.link.isLive)
        }
      }
    }
    .padding(.bottom, Space.tight)
  }

  private func running(_ stand: CallStand) -> some View {
    VStack(spacing: 0) {
      if !textSize.isAccessibilitySize {
        top(stand).padding(.horizontal, Space.page).padding(.vertical, Space.m).pageWidth()
        Hairline()
      }
      ScrollView {
        VStack(alignment: .leading, spacing: Space.l) {
          if textSize.isAccessibilitySize { top(stand) }
          CallTranscript(call: stand.call, lines: stand.lines)
          if textSize.isAccessibilitySize, stand.isLive {
            whisper(stand)
            CallMore(stand: stand, act: act)
          }
        }
        .padding(.horizontal, Space.page).padding(.vertical, Space.l).pageWidth()
      }
      // The newest line stays in sight until the owner scrolls away from it.
      .defaultScrollAnchor(.bottom)
      .defaultScrollAnchor(.top, for: .alignment)
    }
    .safeAreaInset(edge: .bottom, spacing: 0) {
      VStack(spacing: 0) {
        if !textSize.isAccessibilitySize, stand.isLive {
          whisper(stand).frame(maxWidth: Compat.isPhone ? Size.column : Size.Mac.computer)
            .padding(.horizontal, Space.composer).padding(.top, Space.ten)
            .frame(maxWidth: .infinity).background(Tint.canvas)
        }
        CallFoot(stand: stand, act: act)
      }
    }
  }

  private func top(_ stand: CallStand) -> some View {
    VStack(alignment: .leading, spacing: Space.m) {
      TimelineView(.periodic(from: .now, by: 1)) { _ in
        CallHeadline(stand: stand, now: workspace.now())
      }
      CallAgreements(call: stand.call, most: 2)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  /// While the owner speaks the bot is silent, and there is nothing to tell it that it does not hear.
  @ViewBuilder private func whisper(_ stand: CallStand) -> some View {
    if !stand.speaker.isOwner {
      CallWhisperLine(isLinked: stand.isLinked, words: $words, act: act)
    }
  }

  private func over(_ stand: CallStand) -> some View {
    ScrollView {
      VStack(alignment: .leading, spacing: Space.l) {
        CallResult(call: stand.call, act: act)
        if stand.lines.isEmpty {
          NoteLine(symbol: "text.page.slash", text: Text(CallWords.noText(stand.call)))
        } else {
          SheetHeading("What was said")
          CallTranscript(call: stand.call, lines: stand.lines)
        }
      }
      .padding(.horizontal, Space.page).padding(.vertical, Space.l).pageWidth()
    }
  }

  /// Before it is signed the card has all there is.
  private func waits(_ call: CallCard) -> some View {
    VStack(spacing: Space.l) {
      Hero(
        .app, state: .waiting, title: Text(MarkedText.attributed(CallWords.question(call))),
        line: Text(MarkedText.attributed(CallWords.line(call))).exactly())
      if let card = talk.record {
        Pill("Open", id: "call.card") { stage.open(card) }
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
  }

  // MARK: What the owner does

  private func leave() {
    if desk?.panel?.surface == CallSurface.id {
      desk?.closePanel()
    } else if let leavesPage {
      leavesPage()
    } else {
      dismiss()
    }
  }

  /// "Take over" was tapped outside the app, and the call is there now.
  private func obey() {
    guard talk.isLive, command.take(talk.id) else { return }
    act(talk.ringsPhone || !talk.canHear ? .ring : .takeOver)
  }

  private func act(_ act: CallAct) {
    talk.problem = nil
    switch act {
    case .takeOver: Task { await talk.takeOver() }
    case .listen: talk.listen()
    case .silence: talk.silence()
    case .settings: talk.openSettings()
    case .handBack:
      if talk.sound == .speaks {
        talk.handBack()
      } else {
        Task { await talk.tell(.handBack(CallHandBack()), as: act) }
      }
    case .ring: Task { await talk.tell(.take(CallTake()), as: act) }
    case .hangUp:
      // Without a connection it goes out as soon as there is one.
      guard workspace.link.isLive else { return later(.hangUp(CallHangUp())) }
      Task { await talk.tell(.hangUp(CallHangUp()), as: act) }
    case .undo(let promise): later(.undo(CallUndo(promise: promise)))
    case .whisper(let said):
      Task {
        if await talk.tell(.whisper(CallWhisper(text: said)), as: act) {
          stage.done = DoneLine("Your bot was told")
        } else if words.isEmpty {
          words = said
        }
      }
    }
  }

  private func later(_ answer: CallAnswer) {
    let (stage, card) = (stage, talk.record)
    Task { await stage.perform(CallModule.answer(answer), card: card) }
  }
}

/// The calls that this device has begun to show on its lock screen. "Stop following" holds: none begins twice.
@MainActor final class FollowedCalls {
  var runs: Set<RunId> = []
}

extension View {
  /// Shows a call that has just begun on the lock screen, where the device can do that.
  func followsCall(_ card: CardRecord?, stage: Stage) -> some View {
    modifier(FollowsCall(card: card, stage: stage))
  }
}

private struct FollowsCall: ViewModifier {
  let card: CardRecord?
  let stage: Stage
  @Environment(\.runFollower) private var follower

  private var one: FollowedRun? {
    guard let card, case .call(let call) = card.body, call.step == .calling, let run = call.runId
    else { return nil }
    return FollowedRun(
      run: run, thread: card.threadId, state: .running,
      call: FollowedCall(id: call.callId, who: call.business))
  }

  func body(content: Content) -> some View {
    content.task(id: one?.run) {
      guard let follower, let one else { return }
      let followed = stage.lasting("followed-calls") { FollowedCalls() }
      guard followed.runs.insert(one.run).inserted, !follower.isFollowing(one.run) else { return }
      await follower.follow(one)
    }
  }
}
