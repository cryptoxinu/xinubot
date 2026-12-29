import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol

/// Who speaks now, with whom, and for how long.
struct CallHeadline: View {
  let stand: CallStand
  let now: Date

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      TileRow(
        CallWords.symbol(stand), title: Text(CallWords.title(stand)),
        line: Text(MarkedText.attributed(CallWords.line(stand, now: now))).exactly())
      if !stand.isLinked {
        NoteLine(
          symbol: "wifi.slash",
          text: Text("No connection to your Mac. The call goes on, and the text comes after it."))
      }
      if let problem = stand.problem {
        NoteLine(
          symbol: "exclamationmark.triangle", text: Text(MarkedText.attributed(problem)).exactly(),
          tint: Tint.danger)
      }
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("call.now")
  }
}

/// What was agreed, each beside the line of the sheet that allows it, and what is left for the owner.
struct CallAgreements: View {
  let call: CallCard
  /// While the call runs only the newest are shown.
  var most = Int.max

  private var agreed: ArraySlice<CallAgreed> { (call.agreed ?? []).suffix(most) }
  private var left: ArraySlice<String> { (call.left ?? []).suffix(most) }

  var body: some View {
    if !agreed.isEmpty || !left.isEmpty {
      VStack(alignment: .leading, spacing: Space.s) {
        ForEach(Array(agreed.enumerated()), id: \.offset) { _, one in
          point("checkmark", one.what, note: "You signed: \(one.signed)")
        }
        ForEach(Array(left.enumerated()), id: \.offset) { _, one in
          point("questionmark", one, note: "Not on your sheet, so it is left to you")
        }
      }
      .accessibilityIdentifier("call.agreed")
    }
  }

  private func point(_ symbol: String, _ words: String, note: String) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: Space.s) {
      Image(systemName: symbol).font(Letters.wordSymbol).accessibilityHidden(true)
      VStack(alignment: .leading, spacing: Space.hair) {
        Text(MarkedText.attributed(words)).exactly().font(Letters.second.medium)
        Text(MarkedText.attributed(note)).exactly().font(Letters.small)
          .foregroundStyle(Tint.text2)
      }
      .fixedSize(horizontal: false, vertical: true)
    }
    .foregroundStyle(Tint.ink)
    .accessibilityElement(children: .combine)
  }
}

/// What was said, line by line: the other side on the left, the owner's side on the right.
struct CallTranscript: View {
  let call: CallCard
  let lines: [CallLine]

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      ForEach(Array(lines.enumerated()), id: \.element.n) { index, line in
        row(line, isNew: index == 0 || lines[index - 1].who != line.who)
      }
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("call.lines")
  }

  @ViewBuilder private func row(_ line: CallLine, isNew: Bool) -> some View {
    let isOurs = line.who != .them
    switch line.who {
    case .note, .unknown: EventLine(Text(MarkedText.attributed(line.text)).exactly())
    case .them, .bot, .owner:
      VStack(alignment: isOurs ? .trailing : .leading, spacing: Space.xs) {
        if isNew {
          Text(MarkedText.attributed(CallWords.who(line.who, call))).font(Letters.small)
            .foregroundStyle(Tint.text2).padding(.top, Space.s)
        }
        TalkSide(isOwner: isOurs) {
          Bubble(from: line.who == .owner ? .owner : .bot) {
            // Words that are still being heard are grey and open at the end: they can become others.
            Text(MarkedText.attributed(CallWords.said(line))).exactly()
              .foregroundStyle(
                line.state == .hearing && line.who != .owner
                  ? AnyShapeStyle(Tint.text2) : AnyShapeStyle(.foreground))
          }
        }
      }
      .frame(maxWidth: .infinity, alignment: isOurs ? .trailing : .leading)
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(Text(verbatim: CallWords.aloud(line, call)))
    }
  }
}

/// What the owner can do while it runs. The large button takes the call over, and gives it back.
struct CallFoot: View {
  let stand: CallStand
  let act: (CallAct) -> Void
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    VStack(spacing: Space.ten) {
      if stand.isRefused { refused }
      if stand.isLive { main }
      // At the largest letters they come after the text: here they would leave no room for it.
      if !textSize.isAccessibilitySize || !stand.isLive { CallMore(stand: stand, act: act) }
    }
    .frame(maxWidth: Compat.isPhone ? Size.column : Size.Mac.computer)
    .padding(.horizontal, Space.composer).padding(.vertical, Space.ten)
    .frame(maxWidth: .infinity).background(Tint.canvas)
  }

  @ViewBuilder private var main: some View {
    if stand.asking != nil, stand.speaker != .here {
      Pill("One moment", symbol: "phone", size: .large, id: "call.asking") {}.disabled(true)
    } else {
      buttons
    }
  }

  private var handBack: some View {
    Pill(
      "Hand back to your bot", symbol: "arrow.uturn.backward",
      stand.speaker == .here || !stand.canHear ? .main : .pale, size: .large, id: "call.hand_back"
    ) { act(.handBack) }
    .disabled(!stand.isLinked)
  }

  @ViewBuilder private var buttons: some View {
    switch stand.speaker {
    case .bot:
      Pill(
        stand.call.live?.needs == nil ? "Take over" : "Speak with them", symbol: "mic",
        size: .large, id: "call.take_over"
      ) { act(stand.ringsPhone || !stand.canHear ? .ring : .takeOver) }
      .disabled(!stand.isLinked)
    case .taking:
      Pill("One moment", symbol: "mic", size: .large, id: "call.taking") {}.disabled(true)
    case .phoneRings:
      Pill("Your phone rings", symbol: "phone", size: .large, id: "call.rings") {}.disabled(true)
    case .here: handBack
    case .elsewhere, .onPhone:
      // They pick up here what they began on another device.
      if stand.canHear {
        Pill("Speak here", symbol: "mic", size: .large, id: "call.take_over") { act(.takeOver) }
          .disabled(!stand.isLinked)
      }
      handBack
    }
  }

  private var refused: some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      NoteLine(
        symbol: "mic.slash",
        text: Text(
          "Xinu Bot may not use the microphone. Allow it in Settings, or let your phone ring."))
      HStack(spacing: Space.l) {
        WordButton("Open Settings", .ink, id: "call.settings") { act(.settings) }
        WordButton("Ring my phone", .ink, id: "call.ring") { act(.ring) }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

/// Listening and hanging up.
struct CallMore: View {
  let stand: CallStand
  let act: (CallAct) -> Void

  var body: some View {
    ButtonRow {
      if stand.canHear, !stand.speaker.isOwner || stand.speaker == .elsewhere,
        stand.speaker != .taking
      {
        if stand.isHeard {
          Pill("Stop listening", symbol: "speaker.slash", .pale, size: .large, id: "call.silence") {
            act(.silence)
          }
        } else {
          Pill("Listen in", symbol: "speaker.wave.2", .pale, size: .large, id: "call.listen") {
            act(.listen)
          }
          .disabled(!stand.isLinked)
        }
      }
      Pill(
        stand.asking == .hangUp ? "Hanging up" : "Hang up", symbol: "phone.down", .danger,
        size: .large, id: "call.hang_up"
      ) { act(.hangUp) }
      .disabled(stand.asking == .hangUp)
    }
  }
}

/// A word for the bot alone. The other side hears nothing of it, and it allows nothing that is not on the sheet.
struct CallWhisperLine: View {
  let isLinked: Bool
  @Binding var words: String
  let act: (CallAct) -> Void

  var body: some View {
    HStack(spacing: Space.s) {
      TextField("Tell your bot something", text: $words, axis: .vertical).lineLimit(1...3)
        .entryLook().onSubmit(send).accessibilityIdentifier("call.whisper")
      if !isEmpty {
        Button(action: send) { ComposerButton(.send, isReady: isLinked) }
          .buttonStyle(.plain).disabled(!isLinked)
          .accessibilityLabel("Tell it").accessibilityIdentifier("call.whisper_send")
      }
    }
  }

  private var isEmpty: Bool { words.allSatisfy(\.isWhitespace) }
  private func send() {
    guard !isEmpty, isLinked else { return }
    act(.whisper(String(words.prefix(Self.longest))))
    words = ""
  }
  private static let longest = 300
}

/// What came of a call. It stands above the text of it.
struct CallResult: View {
  let call: CallCard
  let act: (CallAct) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: Space.l) {
      TileRow(
        CallWords.symbol(call), title: Text(MarkedText.attributed(CallWords.question(call))),
        line: Text(MarkedText.attributed(CallWords.line(call))).exactly())
      if let said = call.said, !said.isEmpty {
        Text(MarkedText.attributed(said)).exactly().font(Letters.message)
          .fixedSize(horizontal: false, vertical: true).foregroundStyle(Tint.ink)
      }
      CallAgreements(call: call)
      CallPromises(call: call, canUndo: true, act: act)
      Facts {
        if let caller = call.caller {
          if let maybe = caller.maybe { FieldLine("Perhaps", CallWords.maybe(maybe)) }
          if let wants = caller.wants { FieldLine("They wanted", wants) }
        } else {
          FieldLine("It asked", call.asks)
        }
        if let cost = CallWords.cost(call) { FieldLine("Time and price", cost) }
        if let costs = call.costs { FieldLine("Of that", CallWords.parts(costs)) }
      }
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("call.result")
  }
}

/// What the bot promised to somebody who called. One tap takes back what can be taken back.
struct CallPromises: View {
  let call: CallCard
  let canUndo: Bool
  let act: (CallAct) -> Void

  var body: some View {
    if let promises = call.promises, !promises.isEmpty {
      VStack(alignment: .leading, spacing: Space.s) {
        SheetHeading("What it promised")
        ForEach(promises, id: \.id) { one in
          VStack(alignment: .leading, spacing: Space.xs) {
            Text(MarkedText.attributed(one.what)).exactly().font(Letters.second)
              .fixedSize(horizontal: false, vertical: true).foregroundStyle(Tint.ink)
            if let state = CallWords.state(of: one) {
              Text(verbatim: state).font(Letters.small).foregroundStyle(Tint.text2)
            }
            if one.state == .open, canUndo {
              WordButton("Undo", .ink, id: "call.undo.\(one.id)") { act(.undo(one.id)) }
            }
          }
        }
      }
    }
  }
}
