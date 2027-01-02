import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// Calls: the phone service, where the owner is reached, how their bots call, and whether somebody answers for them.
struct CallsPage: View {
  @State private var model: CallsModel
  private let workspace: Workspace
  private let stage: Stage

  init(_ model: CallsModel, workspace: Workspace, stage: Stage) {
    _model = State(initialValue: model)
    self.workspace = workspace
    self.stage = stage
  }

  var body: some View {
    SidePage("Calls", id: "calls") {
      if let view = model.view {
        CallsParts(model: model, view: view, sign: sign, connect: connect)
          .disabled(!workspace.link.isLive || model.isBusy)
      } else {
        Hero(
          .app, state: .waiting, title: Text(model.problem == nil ? "One moment" : "Not known yet"),
          line: Text(address: model.problem ?? "Your Mac says how calls stand."))
      }
    }
    .rereads(workspace, stage) { await model.read() }
  }

  /// The sheet shows it whole and asks for the face. The page reads anew once it is closed.
  private func sign(_ sheet: @escaping @MainActor () async -> OwnerBody?) {
    Task {
      guard let body = await sheet() else { return }
      await stage.perform(.sign(.owner(body)), card: nil)
    }
  }

  private func connect() {
    Task { await stage.perform(.open(surface: ConnectionsSurface.id, [:]), card: nil) }
  }
}

/// All of the page, without its scrolling.
struct CallsParts: View {
  @Bindable var model: CallsModel
  let view: CallsView
  let sign: (@escaping @MainActor () async -> OwnerBody?) -> Void
  let connect: () -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: Space.ten) {
      if let problem = model.problem ?? view.problem {
        NoteLine(
          symbol: "exclamationmark.triangle", text: Text(MarkedText.attributed(problem)).exactly(),
          tint: Tint.danger
        )
        .padding(.horizontal, Space.page).accessibilityIdentifier("calls.problem")
      }
      part("Phone service", id: "calls.line") { service }
      if view.line?.state == .on {
        part("Where you are reached", id: "calls.number") { reached }
        part("How your bots call", id: "calls.choice") { choices }
        part("Calls to you", id: "calls.answering") { answering }
      }
    }
  }

  private func part<Content: View>(
    _ title: LocalizedStringKey, id: String, @ViewBuilder _ content: () -> Content
  ) -> some View {
    VStack(alignment: .leading, spacing: Space.m) {
      Text(title).font(Letters.message.semibold).foregroundStyle(Tint.ink)
        .accessibilityAddTraits(.isHeader)
      content()
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(Space.l).ground(.card).padding(.horizontal, Space.l)
    .accessibilityElement(children: .contain).accessibilityIdentifier(id)
  }

  private func note(_ words: LocalizedStringKey) -> some View {
    Text(words).font(Letters.second).foregroundStyle(Tint.text2)
      .fixedSize(horizontal: false, vertical: true)
  }

  // MARK: The phone service

  @ViewBuilder private var service: some View {
    if let line = view.line, line.state == .on {
      Facts {
        FieldLine("Calls come from", CallWords.number(line.sheet.number))
        FieldLine(
          "This month",
          "\(CallWords.money(view.spentMicro)) of at most \(CallWords.money(line.sheet.monthMicro))"
        )
      }
      WordButton("Disconnect it", .danger, id: "calls.line_off") { Task { await model.endLine() } }
    } else {
      if view.line?.state == .closed {
        NoteLine(
          symbol: "phone.down",
          text: Text(
            MarkedText.attributed(
              "The service takes no more calls of this account. \(view.line?.problem ?? "")")),
          tint: Tint.danger)
      }
      if view.lines.isEmpty {
        note(
          "Your bots can call a business for you. For that you need an account and a number at a phone service."
        )
        Pill("Open Connections", id: "calls.connect", action: connect)
      } else {
        if view.lines.count > 1 {
          ForEach(view.lines, id: \.accountId) { one in
            AnswerRow(
              Text(MarkedText.attributed(one.label)), isPicked: one.accountId == model.lineAccount,
              id: "calls.account"
            ) { model.account = one.accountId }
          }
        }
        field("The number that calls come from", $model.line, id: "calls.line_number")
          .numberEntry()
        month($model.lineMonth, id: "calls.line_month")
        Pill("Read and sign", id: "calls.line_sign") { sign(model.lineSheet) }
          .disabled(model.line.count(where: \.isNumber) < 10)
      }
    }
  }

  private func field(_ title: LocalizedStringKey, _ text: Binding<String>, id: String) -> some View
  {
    TextField(title, text: text).entryLook().accessibilityIdentifier(id)
  }

  private func month(_ dollars: Binding<Int>, id: String) -> some View {
    Sentence {
      Text("At most").font(Letters.message)
      InlinePill(CallWords.money(dollars.wrappedValue * CallsModel.dollar), id: id) {
        Picker("At most", selection: dollars) {
          ForEach([5, 10, 20, 50, 100], id: \.self) {
            Text(verbatim: CallWords.money($0 * CallsModel.dollar)).tag($0)
          }
        }
        .pickerStyle(.inline)
      }
      Text("in a month").font(Letters.message)
    }
    .foregroundStyle(Tint.ink)
  }

  // MARK: Where the owner is reached

  @ViewBuilder private var reached: some View {
    if let asked = view.asked {
      note("A call with a code went to \(CallWords.number(asked)).")
      field("The code", $model.code, id: "calls.code").numberEntry()
      ActRow {
        Pill("Go on", id: "calls.check_code") { Task { await model.checkCode() } }
          .disabled(model.code.allSatisfy(\.isWhitespace))
        WordButton("Call again", id: "calls.code_again") { Task { await model.sendCode() } }
          .disabled(!isWhole)
      }
    } else {
      if let name = view.name, let number = view.number {
        FieldLine("Now", "\(name), \(CallWords.number(number))")
      } else {
        note(
          "Whoever is called hears this name and number, and your own phone rings there when you take a call over."
        )
      }
      field("Your name", $model.name, id: "calls.name")
      field("Your phone number", $model.number, id: "calls.own_number").numberEntry()
      Pill("Call me with a code", id: "calls.send_code") { Task { await model.sendCode() } }
        .disabled(!isWhole)
    }
  }

  private var isWhole: Bool {
    !model.name.allSatisfy(\.isWhitespace) && model.number.count(where: \.isNumber) >= 10
  }

  // MARK: How it calls

  @ViewBuilder private var choices: some View {
    let name = view.name ?? "your name"
    VStack(spacing: 0) {
      AnswerRow(
        Text("In your name"), line: Text(verbatim: "“Hi, I'd like … The name is \(name) …”"),
        isPicked: view.opening == .plain, id: "calls.opening_plain"
      ) { Task { await model.choose(opening: .plain) } }
      AnswerRow(
        Text("Says that it is automated"),
        line: Text(verbatim: "“Hi, automated call for \(name). I'd like …”"),
        isPicked: view.opening == .saysIt, id: "calls.opening_says_it"
      ) { Task { await model.choose(opening: .saysIt) } }
    }
    Hairline()
    if view.voices.count > 1 {
      Sentence {
        Text("It speaks with the voice of").font(Letters.message)
        InlinePill(CallWords.voice(view.voice), id: "calls.voice") {
          ForEach(view.voices, id: \.rawValue) { one in
            Button(CallWords.voice(one)) { Task { await model.choose(voice: one) } }
          }
        }
      }
      .foregroundStyle(Tint.ink)
    } else if view.voices.isEmpty {
      note("No voice is connected yet. It needs a key of Gemini, Grok or OpenAI under Connections.")
    }
    Sentence {
      Text("When I take a call over, I speak").font(Letters.message)
      InlinePill(view.takes == .phone ? "on my phone line" : "in the app", id: "calls.takes") {
        Button("in the app") { Task { await model.choose(takes: .app) } }
        Button("on my phone line") { Task { await model.choose(takes: .phone) } }
      }
    }
    .foregroundStyle(Tint.ink)
    Toggle(
      isOn: Binding(
        get: { view.keepsText }, set: { keep in Task { await model.choose(keepText: keep) } })
    ) {
      VStack(alignment: .leading, spacing: Space.hair) {
        Text("Keep the text of calls").font(Letters.message).foregroundStyle(Tint.ink)
        note("The sound is never kept.")
      }
    }
    .accessibilityIdentifier("calls.keep")
  }

  // MARK: Calls to the owner

  @ViewBuilder private var answering: some View {
    if view.answers, let sheet = view.sheet {
      Facts {
        FieldLine("It says", sheet.greeting)
        FieldLine("Appointments", CallWords.times(sheet.appointments))
        FieldLine("At most", CallWords.month(sheet))
      }
      WordButton("Stop answering", .danger, id: "calls.answering_off") {
        Task { await model.endAnswering() }
      }
    } else if view.number == nil {
      note("First say where you are reached. A caller who needs you is put through there.")
    } else {
      note(
        "A bot answers calls to that number, finds out who it is and what they want, and takes a message. It tells nothing about you, and it never trusts a number."
      )
      Sentence {
        Text("Each call at most").font(Letters.message)
        InlinePill("\(model.minutes) minutes", id: "calls.minutes") {
          Picker("Each call at most", selection: $model.minutes) {
            ForEach([3, 5, 10], id: \.self) { Text("\($0) minutes").tag($0) }
          }
          .pickerStyle(.inline)
        }
      }
      .foregroundStyle(Tint.ink)
      month($model.answerMonth, id: "calls.answer_month")
      if !view.calendars.isEmpty { appointments }
      Pill("Read and sign", id: "calls.answering_sign") { sign(model.answeringSheet) }
        .disabled(model.calendar != nil && model.from >= model.to)
    }
  }

  @ViewBuilder private var appointments: some View {
    Sentence {
      Text("It may offer appointments").font(Letters.message)
      InlinePill(calendarName, id: "calls.calendar") {
        Button("in no calendar") { model.calendar = nil }
        ForEach(view.calendars, id: \.accountId) { one in
          Button("in \(one.label)") { model.calendar = one.accountId }
        }
      }
      if model.calendar != nil {
        InlinePill(model.days.rawValue, id: "calls.days") {
          ForEach(CallsModel.Days.allCases, id: \.self) { some in
            Button(some.rawValue) { model.days = some }
          }
        }
        Text("from").font(Letters.message)
        hour($model.from, id: "calls.from")
        Text("to").font(Letters.message)
        hour($model.to, id: "calls.to")
        Text("of").font(Letters.message)
        InlinePill("\(model.length) minutes", id: "calls.length") {
          ForEach([15, 30, 45, 60, 90], id: \.self) { some in
            Button("\(some) minutes") { model.length = some }
          }
        }
      }
    }
    .foregroundStyle(Tint.ink)
    if model.calendar != nil {
      Toggle(isOn: $model.mayMove) {
        Text("It may also move one that it made").font(Letters.message).foregroundStyle(Tint.ink)
      }
      .accessibilityIdentifier("calls.may_move")
    }
  }

  private var calendarName: String {
    view.calendars.first { $0.accountId == model.calendar }.map { "in \($0.label)" }
      ?? "in no calendar"
  }

  private func hour(_ hour: Binding<Int>, id: String) -> some View {
    InlinePill(CallsModel.hour(hour.wrappedValue), id: id) {
      ForEach(6..<23, id: \.self) { some in
        Button(CallsModel.hour(some)) { hour.wrappedValue = some }
      }
    }
  }
}
