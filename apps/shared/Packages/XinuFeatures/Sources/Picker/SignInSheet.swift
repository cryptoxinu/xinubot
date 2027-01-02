import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// The one sheet of a sign-in. It is as high as what it says.
struct SignInSheet: View {
  @State private var flow: SignInFlow
  @Environment(\.dismiss) private var dismiss
  @Environment(\.scenePhase) private var scenePhase

  init(_ flow: SignInFlow) { _flow = State(initialValue: flow) }

  var body: some View {
    let parts = SignInParts(flow: flow)
    AskSheet {
      parts.words
      if let problem = flow.problem {
        Say(problem, font: Letters.second, colour: Tint.danger)
          .accessibilityIdentifier("sign_in.problem")
      }
    } buttons: {
      parts.buttons
    }
    .disabled(flow.isBusy)
    .task(id: flow.isLive) { await flow.follow() }
    .onChange(of: scenePhase) { if scenePhase == .background { flow.drop() } }
    .onChange(of: flow.isDone) { _, isDone in if isDone { dismiss() } }
    .onDisappear { flow.closed() }
    .accessibilityElement(children: .contain).accessibilityIdentifier("sign_in.sheet")
  }
}

/// What stands in the sheet and what stands at its foot. A picture of it needs no sheet.
@MainActor
struct SignInParts {
  @Bindable var flow: SignInFlow

  init(flow: SignInFlow) { _flow = Bindable(flow) }

  @ViewBuilder var words: some View {
    if let signIn = flow.signIn {
      switch flow.page {
      case .start: standing(signIn)
      case .key:
        head(signIn)
        OnceField(text: $flow.key, "Paste the key here") { await flow.handOver() }
      case .allow: allowing(signIn)
      case .removal:
        VaultFace(of: signIn)
        HeroWords(
          title: Text(verbatim: "Remove \(signIn.label)?").exactly(),
          line: Text(verbatim: PickerWords.removal(signIn)).exactly())
      case .name:
        head(signIn)
        naming("What you call it")
      case .aside:
        head(signIn)
        Say(
          "Your Mac has the key and keeps it aside until you have said there that this \(Compat.deviceWord) is yours.",
          colour: Tint.ink)
      }
    } else if let door = flow.door {
      opening(door)
    } else if flow.isGone {
      Image(systemName: "exclamationmark.triangle").font(Letters.title)
        .foregroundStyle(Tint.ink).accessibilityHidden(true)
      Say("This sign-in is no longer available.", colour: Tint.ink)
        .accessibilityIdentifier("sign_in.gone")
    } else {
      Avatar(.app, state: flow.model.problem == nil ? .working : .asleep, size: Size.Avatar.sheet)
      Say(flow.model.problem ?? "One moment", colour: Tint.ink)
    }
  }

  @ViewBuilder var buttons: some View {
    if let signIn = flow.signIn {
      switch flow.page {
      case .start: acts(signIn)
      case .key:
        handOver { await flow.handOver() }
        WordButton("Back", id: "sign_in.back") { flow.show(.start) }
      case .allow:
        BigPill(flow.accessAction, id: "sign_in.allow") {
          await flow.allow()
        }
        .disabled(!flow.canAllow)
        if let missing = flow.missing {
          Say(missing, font: Letters.second).accessibilityIdentifier("sign_in.missing")
        }
        WordButton("Cancel", id: "sign_in.not_now") { flow.close() }
      case .removal:
        BigPill("Remove", .danger, id: "sign_in.remove_now") { await flow.remove() }
          .disabled(!flow.isLive)
        BigPill("Keep", .pale, id: "sign_in.keep") { flow.show(.start) }
      case .name:
        BigPill("Save", id: "sign_in.rename_now") { await flow.rename() }
          .disabled(!flow.canRename)
        WordButton("Back", id: "sign_in.back") { flow.show(.start) }
      case .aside: BigPill("Got it", id: "sign_in.ok") { flow.close() }
      }
    } else if let door = flow.door {
      if door.asks.contains(.plan) {
        BigPill("Sign in", id: "sign_in.open") { await flow.open() }.disabled(!flow.canOpen)
      } else {
        handOver { await flow.open() }.disabled(!flow.canOpen)
      }
    } else if flow.isGone {
      BigPill("Close", id: "sign_in.ok") { flow.close() }
    }
  }

  private func handOver(_ action: @escaping () async -> Void) -> some View {
    let words = flow.hasKey ? "Hand it to my Mac" : "Try this address"
    return BigPill(words, id: "sign_in.hand_over", action: action)
      .disabled(!flow.isLive)
  }

  @ViewBuilder private func head(_ signIn: ModelSignIn) -> some View {
    VaultFace(of: signIn)
    HeroWords(
      title: Text(verbatim: signIn.label).exactly(), line: Text(verbatim: signIn.text).exactly())
  }

  // MARK: A new one

  @ViewBuilder private func opening(_ door: ModelDoor) -> some View {
    VaultFace(of: door)
    HeroWords(title: flow.isAnother ? door.another : door.title, line: nil)
    if door.asks.contains(.plan) {
      Say(
        "You sign in at the company itself, and your Mac never sees your password. The plan answers when you write. Whether routines may use it too, you say on the page Models."
      )
    }
    if door.asks.contains(.name) {
      naming("What you call it")
    } else if flow.isAnother {
      naming("What you call it, if you like")
    }
    if door.asks.contains(.address) {
      let proxy = door.id == "claude-proxy"
      let label: LocalizedStringKey =
        proxy ? "Socket path or HTTPS address ending in /v1" : "Its address, with https"
      TextField(label, text: $flow.address, prompt: hint(label))
        .plainEntry().entryLook()
        .accessibilityIdentifier("sign_in.address")
      if proxy {
        Say(
          "This proxy sends your messages to Claude. Sign in at the proxy. Only paste its own key here. A private socket can work without a key."
        )
      }
    }
    if door.asks.contains(.key) {
      if flow.hasKey { OnceField(text: $flow.key, "Paste the key here") { await flow.open() } }
      if flow.mayHaveNoKey {
        AnswerRow(Text("It asks for no key"), isPicked: !flow.hasKey, id: "sign_in.no_key") {
          flow.hasKey.toggle()
        }
      }
    }
  }

  private func naming(_ words: LocalizedStringKey) -> some View {
    TextField(words, text: $flow.name, prompt: hint(words)).entryLook()
      .accessibilityIdentifier("sign_in.name")
  }

  private func hint(_ words: LocalizedStringKey) -> Text {
    Text(words).foregroundStyle(Tint.text2)
  }

  // MARK: One that is there

  @ViewBuilder private func standing(_ signIn: ModelSignIn) -> some View {
    head(signIn)
    if signIn.state == .waiting, signIn.takesCode == true {
      Say("Sign in on the page that opens. It then shows a code, and your Mac waits for it.")
      OnceField(text: $flow.code, "Paste the code here") { await flow.handIn() }
    } else if signIn.state == .waiting, let code = signIn.userCode {
      Say("Type this code on the page that opens:")
      Text(verbatim: code).font(Letters.address).foregroundStyle(Tint.ink)
        .textSelection(.enabled).privacySensitive()
        .accessibilityLabel(Text(verbatim: code.map(String.init).joined(separator: " ")))
        .accessibilityIdentifier("sign_in.code")
      QuietAction(.copy, id: "sign_in.copy") { Compat.copy(code) }
    }
    if let use = PickerWords.use(signIn) { Say(use) }
    if let whose = PickerWords.whose(signIn) { Say(whose, font: Letters.second) }
    if let account = signIn.account {
      if let ends = PickerWords.ends(account, now: .now) { Say(ends, colour: Tint.ink) }
      Say(PickerWords.month(account), font: Letters.second)
        .accessibilityIdentifier("sign_in.month")
    }
  }

  @ViewBuilder private func acts(_ signIn: ModelSignIn) -> some View {
    let isPlan = signIn.paid == .plan
    Group {
      if flow.model.mayUse(signIn) {
        BigPill("Use this account", id: "sign_in.use") { await flow.use() }
      }
      switch signIn.state {
      case .waiting:
        if signIn.takesCode == true, !flow.code.isEmpty {
          BigPill("Hand it to my Mac", id: "sign_in.hand_in") { await flow.handIn() }
        } else if signIn.verificationUrl != nil {
          BigPill("Open the page", id: "sign_in.browse") { await flow.browse() }
        }
        BigPill("Cancel", .pale, id: "sign_in.give_up") { await flow.giveUp() }
      case .signedOut: BigPill("Sign in", id: "sign_in.start") { await flow.start() }
      case .lost where isPlan:
        BigPill("Sign in again", id: "sign_in.start") { await flow.start() }
      case .failed where isPlan:
        BigPill("Try again", id: "sign_in.start") { await flow.start() }
      case .needsKey, .lost:
        BigPill("Paste the key", id: "sign_in.key") { flow.show(.key) }
      case .works, .limit:
        if signIn.mayBeUsed {
          BigPill("Change what may use it", .pale, id: "sign_in.change") { flow.show(.allow) }
        } else {
          BigPill("Let your bots use it", id: "sign_in.change") { flow.show(.allow) }
        }
        if signIn.keyName != nil {
          BigPill("Another key", .pale, id: "sign_in.key") { flow.show(.key) }
        }
      case .failed:
        BigPill("Try again", id: "sign_in.again") { await flow.again() }
        if signIn.keyName != nil {
          BigPill("Another key", .pale, id: "sign_in.key") { flow.show(.key) }
        }
      case .paused where signIn.account != nil:
        BigPill("Resume", id: "sign_in.resume") { await flow.resume() }
      case .gettingReady, .paused, .unknown: EmptyView()
      }
      if let account = signIn.account {
        ButtonRow {
          Pill("Rename", .pale, id: "sign_in.rename") { flow.beginRename() }
            .frame(maxWidth: .infinity)
          if account.status != .paused {
            Pill("Pause", .pale, id: "sign_in.pause") { Task { await flow.pause() } }
              .frame(maxWidth: .infinity)
          }
        }
      }
    }
    .disabled(!flow.isLive)
    WordButton("Remove sign-in", .danger, id: "sign_in.remove") { flow.show(.removal) }
  }

  // MARK: What may use it

  @ViewBuilder private func allowing(_ signIn: ModelSignIn) -> some View {
    VaultFace(of: signIn)
    HeroWords(
      title: Text(address: PickerWords.accessTitle(signIn)),
      line: signIn.models.map { Text(verbatim: PickerWords.opens($0)) })
    if let whose = PickerWords.whose(signIn, saysCompany: true) {
      Say(whose, font: Letters.second)
    }
    VStack(spacing: 0) {
      ForEach(flow.allSpaces, id: \.self) { space in
        AnswerRow(
          Text(verbatim: Words.space(space)).exactly(), isPicked: flow.spaces.contains(space),
          prominentCheck: true, id: "sign_in.space.\(space)"
        ) { if flow.spaces.remove(space) == nil { flow.spaces.insert(space) } }
      }
    }
    if let losingAccess = flow.losingAccess { Say(losingAccess, colour: Tint.ink) }
    if flow.turnsOff {
      Say("Your Mac keeps the sign-in.")
    } else {
      Hairline()
      questions(signIn)
    }
  }

  /// A sign-in that is somebody else's never goes in, so there is no answer for it here (R-248).
  @ViewBuilder private var payers: some View {
    if flow.asksPayer {
      let host = flow.hostName ?? "The one who runs the computer"
      AnswerRow(
        Text("This is my own account, and I pay for it").exactly(), isPicked: flow.payer == .`self`,
        prominentCheck: true, id: "sign_in.payer.self"
      ) { flow.payer = .`self` }
      AnswerRow(
        Text(verbatim: "This is my own account, and \(host) pays for it").exactly(),
        line: Text(verbatim: "\(host) may then see what it costs, at the company itself.")
          .exactly(),
        isPicked: flow.payer == .`operator`, prominentCheck: true, id: "sign_in.payer.operator"
      ) { flow.payer = .`operator` }
    }
  }

  @ViewBuilder private func questions(_ signIn: ModelSignIn) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      payers
      if signIn.paid == .plan || flow.picked.count < 2 {
        AnswerRow(
          Text(address: Self.trainingAsk(signIn)),
          line: Text(verbatim: underTraining(signIn)).exactly(),
          isPicked: flow.doesNotTrain, prominentCheck: true, id: "sign_in.trains"
        ) { flow.doesNotTrain.toggle() }
      } else {
        // The word is stored for each space, and one can have it while the other has not.
        ForEach(flow.picked, id: \.self) { space in
          AnswerRow(
            Text(address: Self.trainingAsk(signIn, from: space)),
            line: Text(verbatim: underTraining(signIn, from: space)).exactly(),
            isPicked: flow.confirmed.contains(space), prominentCheck: true,
            id: "sign_in.trains.\(space)"
          ) { if flow.confirmed.remove(space) == nil { flow.confirmed.insert(space) } }
        }
      }
      if let ask = signIn.extraUseAsk {
        let billing = PickerWords.billing(ask)
        AnswerRow(
          Text(verbatim: billing.title).exactly(),
          line: billing.line.map { Text(verbatim: $0).exactly() },
          isPicked: flow.hasNoExtraUse, prominentCheck: true, id: "sign_in.extra"
        ) { flow.hasNoExtraUse.toggle() }
      }
    }
    Say(
      "This also covers later models. The most expensive ones, and any without a price, ask again.",
      font: Letters.second)
  }

  /// `space`: where each space has a line of its own.
  static func trainingAsk(_ signIn: ModelSignIn, from space: Slug? = nil) -> String {
    let ask =
      signIn.trainingAsk ?? "\(signIn.address ?? signIn.vendorName) does not train on what I send"
    return space.map { "\(ask) from \(Words.space($0))" } ?? ask
  }
  /// Where to look, and what comes of leaving it open.
  private func underTraining(_ signIn: ModelSignIn, from space: Slug? = nil) -> String {
    let bots = space.map { "your bots in \(Words.space($0))" } ?? "your bots"
    let without =
      signIn.paid == .plan
      ? "Without a yes your bots do not use this plan."
      : "Without this \(bots) send it only what is public."
    return [signIn.trainingWhere, without].compactMap(\.self).joined(separator: " ")
  }
}

/// A key, or a code of the company. It goes from here to the Mac and stays nowhere on this device.
struct OnceField: View {
  @Binding var text: String
  let prompt: LocalizedStringResource
  let send: () async -> Void

  init(
    text: Binding<String>, _ prompt: LocalizedStringResource, send: @escaping () async -> Void
  ) {
    _text = text
    (self.prompt, self.send) = (prompt, send)
  }

  var body: some View {
    SecureField(text: $text, prompt: Text(prompt).foregroundStyle(Tint.text2)) { Text(prompt) }
      .secretEntry().entryLook()
      .onSubmit { Task { await send() } }
      .accessibilityIdentifier("sign_in.secret")
  }
}
