import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol

/// The one sheet of a sign-in at a site. It is as high as what it says.
struct SiteSignInSheet: View {
  @State private var flow: SiteSignInFlow
  @Environment(\.dismiss) private var dismiss
  @Environment(\.scenePhase) private var scenePhase

  init(_ flow: SiteSignInFlow) { _flow = State(initialValue: flow) }

  var body: some View {
    SiteSignInPage(flow: flow)
      .onAppear { flow.start() }
      .onChange(of: scenePhase) {
        switch scenePhase {
        case .background: flow.left()
        case .active: Task { await flow.cameBack() }
        default: break
        }
      }
      .onChange(of: flow.isDone) { _, isDone in if isDone { dismiss() } }
      .onDisappear { flow.closed() }
      .onEscape { flow.close() }
      .leftOutOfCaptures()
      .accessibilityElement(children: .contain).accessibilityIdentifier("site.sheet")
  }
}

/// What the sheet shows now. A picture of it needs no sheet.
struct SiteSignInPage: View {
  let flow: SiteSignInFlow

  var body: some View {
    page.disabled(flow.isBusy)
      .onChange(of: flow.page) { _, page in
        // Whoever only hears it has to learn that the site has answered.
        switch page {
        case .said(let said): AccessibilityNotification.Announcement(said.words).post()
        case .code: AccessibilityNotification.Announcement(SiteWords.code).post()
        default: break
        }
      }
  }

  @ViewBuilder private var page: some View {
    if case .strange(let strange) = flow.page {
      LookAlikeSheet([strange]) {
        flow.close()
      } insist: {
        flow.insist(on: strange)
      }
    } else {
      let parts = SiteSignInParts(flow: flow)
      AskSheet {
        parts.words
      } buttons: {
        parts.buttons
      }
    }
  }
}

@MainActor
struct SiteSignInParts {
  @Bindable var flow: SiteSignInFlow

  init(flow: SiteSignInFlow) { _flow = Bindable(flow) }

  @ViewBuilder var words: some View {
    switch flow.page {
    case .opening:
      Avatar(.app, state: .working, size: Size.Avatar.sheet)
      name
      Say(flow.note ?? SiteWords.opening)
    case .fields:
      VaultFace(service: flow.ask.name)
      name
      if let note = flow.note { problem(note) }
      if flow.place?.isNew == true { warning(SiteWords.isNew) }
      SiteFields(flow: flow, fields: flow.fields)
      if flow.canKeep {
        CheckLine(Text("Keep it in my vault for the next time"), isOn: $flow.keep)
          .font(Letters.second).multilineTextAlignment(.leading)
          .accessibilityIdentifier("site.keep")
      }
      time
    case .signature:
      VaultFace(service: flow.ask.name)
      name
      Say(SiteWords.notSigned, colour: Tint.ink)
      time
    case .sending:
      Avatar(.app, state: .working, size: Size.Avatar.sheet)
      name
      Say(flow.isSent ? SiteWords.asking : SiteWords.sending)
    case .code:
      VaultFace(service: flow.ask.name)
      name
      if let note = flow.note { problem(note) } else { Say(SiteWords.code, colour: Tint.ink) }
      SiteFields(flow: flow, fields: ["code"])
      time
    case .said(let said):
      VaultFace(service: flow.ask.name)
      name
      Say(said.words, colour: Tint.ink).accessibilityIdentifier("site.said")
      if let more = said.more { Say(more, font: Letters.second) }
      if let note = flow.note { problem(note) }
    case .same:
      VaultFace(service: flow.ask.name)
      HeroWords(
        title: Text(verbatim: SiteWords.same).exactly(), line: Text(address: flow.ask.name))
      Say(SiteWords.sameLine, font: Letters.second)
      if let note = flow.note { problem(note) }
    // It has a sheet of its own.
    case .strange: EmptyView()
    }
  }

  /// Whose page it is, as large as anything on the sheet: this is what the owner looks at before they type.
  @ViewBuilder private var name: some View {
    let site = flow.address?.shown ?? flow.ask.site.address
    HeroWords(
      title: Text(address: site),
      line: flow.ask.site.label == site ? nil : Text(address: flow.ask.site.label))
    if flow.page == .fields, let path = flow.address?.path, !path.isEmpty {
      Say(path, font: Letters.second).accessibilityIdentifier("site.path")
    }
  }

  private func problem(_ words: String) -> some View {
    Say(words, font: Letters.second, colour: Tint.danger).accessibilityIdentifier("site.note")
  }
  private func warning(_ words: String) -> some View {
    Label {
      Text(verbatim: words).exactly().fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
    } icon: {
      Image(systemName: "exclamationmark.triangle").accessibilityHidden(true)
    }
    .font(Letters.second).foregroundStyle(Tint.ink)
    .padding(.horizontal, Space.card).padding(.vertical, Space.m)
    .ground(.warning)
    .accessibilityIdentifier("site.new")
  }

  @ViewBuilder private var time: some View {
    if let until = flow.until {
      TimelineView(.periodic(from: .now, by: 1)) { _ in
        Text(verbatim: Words.countdown(until: until, now: flow.now()) ?? SiteWords.over)
          .font(Letters.small).monospacedDigit().foregroundStyle(Tint.text2)
      }
      .accessibilityAddTraits(.updatesFrequently).accessibilityIdentifier("site.time")
    }
  }

  // MARK: The foot

  @ViewBuilder var buttons: some View {
    switch flow.page {
    case .fields:
      signIn.disabled(!flow.canSubmit)
      toPage("Sign in on the page instead")
      cancel
    case .signature:
      signIn
      cancel
    case .code:
      main("Continue", id: "site.hand_in") { await flow.submitCode() }
        .disabled(!flow.canSubmitCode)
      toPage("Look at the page")
      cancel
    case .opening:
      toPage("Sign in on the page instead")
      cancel
    // What was sent goes on without the sheet.
    case .sending: if flow.isSent { close } else { cancel }
    case .said(let said): offer(said.offer)
    case .same:
      main("Yes, the same", id: "site.same") { await flow.answer(same: true) }
        .disabled(!flow.isLive)
      BigPill("No, another one", .pale, id: "site.other") { await flow.answer(same: false) }
        .disabled(!flow.isLive)
      cancel
    case .strange: EmptyView()
    }
  }

  @ViewBuilder private func offer(_ offer: SiteSignInFlow.Offer) -> some View {
    switch offer {
    case .signedIn, .close: main("OK", id: "site.ok") { flow.close() }
    case .again:
      main("Try again", id: "site.again") { await flow.again() }
      toPage("Sign in on the page instead")
      close
    case .page:
      main("Open the page", id: "site.page") { flow.toPage() }
      close
    case .done:
      main("Look at the page", id: "site.page") { flow.toPage() }
      BigPill("Done", .pale, id: "site.done") { await flow.done() }.disabled(!flow.isLive)
      close
    case .look:
      main("Check again", id: "site.look") { await flow.look() }
      toPage("Look at the page")
      close
    }
  }

  private var signIn: some View {
    Pill("Sign in", symbol: "faceid", size: .large, id: "site.submit") {
      Task { if flow.page == .signature { await flow.sign() } else { await flow.submit() } }
    }
    .keyboardShortcut(.defaultAction)
  }
  private func main(
    _ words: String, id: String, action: @escaping () async -> Void
  ) -> some View {
    BigPill(words, id: id, action: action).keyboardShortcut(.defaultAction)
  }
  private func toPage(_ words: LocalizedStringKey) -> some View {
    WordButton(words, id: "site.to_page") { flow.toPage() }
  }
  private var cancel: some View { WordButton("Cancel", id: "site.cancel") { flow.close() } }
  private var close: some View { WordButton("Close", id: "site.close") { flow.close() } }
}

/// The fields that the page asks for, and no others. They go to the Mac alone.
private struct SiteFields: View {
  @Bindable var flow: SiteSignInFlow
  let fields: [String]
  @FocusState private var at: String?

  var body: some View {
    VStack(spacing: Space.ten) {
      ForEach(fields, id: \.self) { field in
        entry(field).entryLook().focused($at, equals: field)
          .submitLabel(field == fields.last ? .go : .next)
          .onSubmit { next(after: field) }
          .accessibilityIdentifier("site.\(field)")
      }
    }
    // On the phone the keys would cover what has to be read first.
    .onAppear { if !Compat.isPhone { at = fields.first } }
  }

  @ViewBuilder private func entry(_ field: String) -> some View {
    switch field {
    case "username":
      // It can be read while it is typed, because a wrong letter is seen nowhere else. No voice says it aloud.
      TextField(text: $flow.username, prompt: hint("Email or name")) { Text("Email or name") }
        .loginEntry(.username).accessibilityLabel("Email or name")
        .accessibilityValue(flow.username.isEmpty ? Text("Empty") : Text("Filled in"))
    case "password":
      SecureField(text: $flow.password, prompt: hint("Password")) { Text("Password") }
        .loginEntry(.password).accessibilityLabel("Password")
    default:
      SecureField(text: $flow.code, prompt: hint("Code")) { Text("Code") }
        .loginEntry(.code).accessibilityLabel("Code")
    }
  }

  private func hint(_ words: LocalizedStringKey) -> Text {
    Text(words).foregroundStyle(Tint.text2)
  }

  private func next(after field: String) {
    if let index = fields.firstIndex(of: field), index + 1 < fields.count {
      at = fields[index + 1]
    } else {
      Task { if field == "code" { await flow.submitCode() } else { await flow.submit() } }
    }
  }
}
