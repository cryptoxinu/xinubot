import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// Which model answers, for this chat, for a bot or for everyone (R-563).
enum PickerSurface: Surface {
  nonisolated static let id = "picker"

  /// From a talk with both, from the page of a bot with that one, and with neither for everyone.
  nonisolated static func route(thread: ThreadId? = nil, bot: Slug? = nil) -> SurfaceRoute {
    var parameters: [String: String] = [:]
    parameters["thread"] = thread
    parameters["bot"] = bot
    return SurfaceRoute(surface: id, parameters: parameters)
  }

  @ViewBuilder static func screen(_ parameters: [String: String], _ context: SurfaceContext)
    -> some View
  {
    if let host = context.stage.host as? any PickerHost {
      let places = [
        parameters["thread"].map(PickerPlace.thread), parameters["bot"].map(PickerPlace.bot),
        .everyone,
      ].compactMap(\.self)
      PickerSheet(ModelPicker(places, host: host, stage: context.stage))
    }
  }
}

struct PickerSheet: View {
  @State private var model: ModelPicker
  @Environment(\.dismiss) private var dismiss

  init(_ model: ModelPicker) { _model = State(initialValue: model) }

  var body: some View {
    ScrollView {
      PickerPages(model: model).padding(.top, Space.xl).padding(.bottom, Space.welcome)
    }
    .scrollBounceBehavior(.basedOnSize)
    .frame(
      minWidth: Compat.isPhone ? nil : Size.panel, minHeight: Compat.isPhone ? nil : Size.panel
    )
    .presentationDetents([.medium, .large])
    .task(id: model.isLive) { await model.load() }
    .onChange(of: model.isDone) { _, isDone in if isDone { dismiss() } }
    .onDisappear { model.closed() }
    .accessibilityElement(children: .contain).accessibilityIdentifier("picker")
  }
}

/// What stands in the sheet. A picture of it needs no sheet.
struct PickerPages: View {
  let model: ModelPicker

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      switch model.page {
      case .models: PickerList(model: model)
      case .bounds: PickerBounds(model: model)
      case .price: if let priced = model.unpriced { PickerPrice(model: model, priced: priced) }
      case .everyone:
        if let preview = model.preview { PickerEveryone(model: model, preview: preview) }
      }
      if let problem = model.problem {
        Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.danger)
          .padding(.horizontal, Space.page).padding(.top, Space.m)
          .accessibilityIdentifier("picker.problem")
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .disabled(model.isBusy)
    .animation(Motion.calm(Motion.settle), value: model.page)
  }
}

/// A page of the sheet that leads back to the models.
struct PickerHead: View {
  let title: LocalizedStringResource
  let back: () -> Void

  var body: some View {
    HStack(spacing: Space.xs) {
      RoundButton("Back", "chevron.left", place: .flat, id: "picker.back", action: back)
      Text(exactly: title).font(Letters.heading).foregroundStyle(Tint.ink)
        .accessibilityAddTraits(.isHeader)
    }
    .padding(.horizontal, Space.s)
  }
}

// MARK: The models

private struct PickerList: View {
  let model: ModelPicker
  /// The groups whose older versions are shown.
  @State private var opened: Set<String> = []

  var body: some View {
    if model.places.count > 1 { places }
    if let answer = model.answer {
      if model.hasModels {
        Text(verbatim: answer.now).exactly().font(Letters.message).foregroundStyle(Tint.ink)
          .padding(.horizontal, Space.page).padding(.top, Space.l)
          .accessibilityIdentifier("picker.now")
        if let agent = answer.agent, agent.only != nil || agent.efficient {
          Text(verbatim: agent.words).exactly().font(Letters.second).foregroundStyle(Tint.text2)
            .padding(.horizontal, Space.page).padding(.top, Space.xs)
            .accessibilityIdentifier("picker.agent")
        }
      }
      if model.isOld {
        Text("Not up to date. Your Mac does not answer.").font(Letters.small)
          .foregroundStyle(Tint.text2).accessibilityIdentifier("picker.old")
          .padding(.horizontal, Space.page).padding(.top, model.hasModels ? Space.xs : Space.l)
      }
      if model.hasModels { models(answer) } else { nothing(answer) }
    } else if model.problem == nil {
      ComingRows("Loading the models").padding(.top, Space.l)
    }
  }

  private var places: some View {
    ThreePills(
      model.places.map { "\(model.title($0))" },
      picked: model.places.firstIndex(of: model.place) ?? 0, id: "picker.place"
    ) { index in Task { await model.look(at: model.places[index]) } }
    .padding(.horizontal, Space.page)
  }

  @ViewBuilder private func models(_ answer: ModelPickerAnswer) -> some View {
    AnswerRow(
      Text("Automatic").font(Letters.lead), line: Text(verbatim: answer.automatic.words).exactly(),
      isPicked: answer.automatic.isChosen, id: "picker.automatic"
    ) { Task { await model.choose(nil) } }
    .disabled(!model.isLive)
    .padding(.horizontal, Space.page).padding(.top, Space.s)
    QuietAction(to: Text("Models Automatic can use"), id: "picker.bounds") { model.show(.bounds) }
      // As far in as the words above it.
      .padding(.leading, Space.page + Size.pointer + Space.card).padding(.bottom, Space.s)
    ForEach(answer.groups, id: \.vendor) { group in
      GroupLabel("\(group.name)", note: PickerWords.paid(group))
      let all = opened.contains(group.vendor)
      ForEach(group.models.filter { all || $0.isNewest || $0.isChosen }, id: \.ref.key) {
        ModelRow(model: $0, picker: model)
      }
      if !all, group.models.contains(where: { !$0.isNewest && !$0.isChosen }) {
        QuietAction(to: Text("Older versions"), id: "picker.older.\(group.vendor)") {
          opened.insert(group.vendor)
        }
        .padding(.leading, Space.page + Size.pointer + Space.card).padding(.vertical, Space.s)
      }
    }
    QuietAction(.add, words: "Add a sign-in", id: "picker.add") {
      model.leave(for: SignInsSurface.list)
    }
    .padding(.horizontal, Space.page).padding(.top, Space.xl)
  }

  @ViewBuilder private func nothing(_ answer: ModelPickerAnswer) -> some View {
    HeroWords(
      title: Text(verbatim: answer.now).exactly(),
      line: Text("Sign in with an existing plan or add a pay-as-you-go key.")
    )
    .padding(.horizontal, Space.page).padding(.vertical, Space.xl)
    .frame(maxWidth: .infinity)
    ForEach(model.doors, id: \.id) { door in
      DoorRow(door: door) { model.leave(for: SignInsSurface.route(through: door.id)) }
    }
  }
}

/// One model. It can be chosen also when it only waits; then somebody else answers until it is back.
private struct ModelRow: View {
  let model: PickerModel
  let picker: ModelPicker
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    let layout =
      textSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
      : AnyLayout(HStackLayout(spacing: Space.m))
    layout {
      AnswerRow(title, line: line, isPicked: model.isChosen, id: "picker.model.\(model.ref.key)") {
        Task { await picker.choose(model) }
      }
      .disabled(!picker.isLive || !canChoose)
      if let levels = model.efforts, !levels.isEmpty, canChoose, help == nil {
        Menu {
          Button("Model default") { choose(nil) }
          ForEach(levels, id: \.rawValue) { level in
            Button {
              choose(level)
            } label: {
              Text(verbatim: level.rawValue.capitalized)
            }
          }
        } label: {
          if let level = model.effort {
            Text("Effort · \(level.rawValue.capitalized)")
          } else {
            Text("Effort")
          }
        }
        .font(Letters.small)
        .disabled(!picker.isLive)
        .accessibilityIdentifier("picker.effort.\(model.ref.key)")
        .accessibilityHint(Text("Choose \(model.name) with this effort"))
      }
      if let help {
        Pill(.pale, size: .small, id: "picker.help.\(model.ref.key)") {
          Task { await picker.help(model) }
        } words: {
          Text(help)
        }
        .accessibilityLabel(Text("\(Text(help)): \(model.name)"))
        // Below the row it stands as far in as its words.
        .padding(.leading, textSize.isAccessibilitySize ? Size.pointer + Space.card : 0)
        .padding(.bottom, textSize.isAccessibilitySize ? Space.m : 0)
      }
    }
    .padding(.horizontal, Space.page)
  }

  private func choose(_ effort: ModelEffort?) {
    var choice = model
    choice.effort = effort
    Task { await picker.choose(choice) }
  }

  private var title: Text {
    Text(verbatim: model.name).exactly().foregroundStyle(model.not == nil ? Tint.ink : Tint.text2)
  }

  private var line: Text {
    let words = Text(verbatim: PickerWords.line(model)).exactly()
    guard model.answersNow else { return words }
    return Text("\(words)\n\(Text("Answers now").font(Letters.small))")
  }

  /// What has to be allowed first cannot be chosen, as the Mac would refuse it. What only waits can.
  private var canChoose: Bool { model.not?.help != .allow && model.not?.help != .price }

  private var help: LocalizedStringResource? {
    switch model.not?.help {
    case .allow: "Allow"
    case .signIn: "Sign in"
    case .price: "Tell the price"
    case .unknown, nil: nil
    }
  }
}

// MARK: The bounds of Automatic

private struct PickerBounds: View {
  let model: ModelPicker

  var body: some View {
    PickerHead(title: "Models Automatic can use") { model.show(.models) }
    if let state = model.answer?.automatic {
      ForEach(state.families, id: \.id) { family in
        AnswerRow(
          Text(verbatim: family.name).exactly(),
          line: Text(verbatim: PickerWords.line(family)).exactly(), isPicked: family.isOn,
          id: "bounds.\(family.id)"
        ) { Task { await model.turn(family) } }
        .padding(.horizontal, Space.page)
      }
      if state.families.isEmpty {
        Text("No models are available to Automatic here.").font(Letters.second)
          .foregroundStyle(Tint.text2).padding(.horizontal, Space.page).padding(.top, Space.m)
      }
      VStack(alignment: .leading, spacing: Space.l) {
        if model.companies.count > 1 { first(state) }
        if state.carefulFromMicro != nil || state.dayLimitMicro != nil { careful(state) }
        if state.isCareful || state.strongToday { today(state) }
      }
      .padding(.horizontal, Space.page).padding(.top, Space.xl)
      .disabled(!model.isLive)
    }
  }

  private func first(_ state: AutomaticState) -> some View {
    let name = model.companies.first { $0.vendor == state.askFirst }?.name
    let usual = PickerWords.first(hasPlan: model.hasPlan)
    return Sentence {
      word("It asks")
      InlinePill(name ?? usual, id: "bounds.first") {
        Button(PickerWords.capital(usual)) { Task { await model.ask(first: nil) } }
        ForEach(model.companies, id: \.vendor) { company in
          Button(company.name) { Task { await model.ask(first: company.vendor) } }
        }
      }
      word("first.")
    }
  }

  /// Of the limit of the day, in hundredths. The limit itself is changed with a signature, under "Limits".
  private static let parts = [40, 60, 80, 100]

  private func careful(_ state: AutomaticState) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text("Daily spending threshold").font(Letters.second.semibold).foregroundStyle(Tint.ink)
        .accessibilityAddTraits(.isHeader)
      InlinePill(PickerWords.careful(state), id: "bounds.careful") {
        if !state.carefulIsPreset {
          Button("Reset to default") { Task { await model.careful(from: nil) } }
        }
        if let limit = state.dayLimitMicro {
          ForEach(Self.parts, id: \.self) { part in
            let micro = limit / 100 * part
            Button("\(PickerWords.amount(micro)), \(Percent.words(part))") {
              Task { await model.careful(from: micro) }
            }
          }
        }
      }
      Text(
        "Once you reach this amount, Automatic uses small models or models on your plans when available for the rest of the day."
      )
      .font(Letters.message).foregroundStyle(Tint.ink)
    }
  }

  @ViewBuilder private func today(_ state: AutomaticState) -> some View {
    if state.strongToday {
      VStack(alignment: .leading, spacing: Space.s) {
        Text("Strong models are back for today.").font(Letters.message).foregroundStyle(Tint.ink)
        QuietAction(.undo, id: "bounds.strong.undo") { Task { await model.strong(today: false) } }
      }
    } else {
      VStack(alignment: .leading, spacing: Space.m) {
        Text("Today has reached that amount.").font(Letters.message).foregroundStyle(Tint.ink)
        Pill("Use the strong model today anyway", .pale, id: "bounds.strong") {
          Task { await model.strong(today: true) }
        }
      }
    }
  }

  private func word(_ words: LocalizedStringKey) -> some View {
    Text(words).font(Letters.message).foregroundStyle(Tint.ink)
  }
}

// MARK: A price

private struct PickerPrice: View {
  let model: ModelPicker
  let priced: PickerModel

  var body: some View {
    PickerHead(title: "What does \(priced.name) cost?") { model.show(.models) }
    VStack(alignment: .leading, spacing: Space.m) {
      Text(PriceFields.why(company)).font(Letters.message).foregroundStyle(Tint.text2)
      PriceFields { await model.tell(price: $0, $1) }
    }
    .disabled(!model.isLive)
    .padding(.horizontal, Space.page).padding(.top, Space.m)
  }

  private var company: String {
    (model.answer?.groups ?? []).first { $0.models.contains { $0.ref == priced.ref } }?.name
      ?? SpendingWords.provider(priced.ref.provider)
  }
}

// MARK: For everyone

private struct PickerEveryone: View {
  let model: ModelPicker
  let preview: EveryonePreview

  var body: some View {
    PickerHead(title: title) { model.show(.models) }
    VStack(alignment: .leading, spacing: Space.m) {
      if model.hasChanged {
        Text("Something has changed. This is how it would be now:").font(Letters.second)
          .foregroundStyle(Tint.text2).accessibilityIdentifier("everyone.changed")
      }
      ForEach(Array(preview.lines.enumerated()), id: \.offset) { _, line in
        let isAlone = preview.lines.count { $0.bot == line.bot } == 1
        Text(verbatim: PickerWords.line(line, isAlone: isAlone)).exactly()
          .font(Letters.message).foregroundStyle(Tint.ink)
      }
      if let talks = PickerWords.talks(preview.talks) {
        Text(verbatim: talks).font(Letters.second).foregroundStyle(Tint.text2)
      }
      if model.canResetBots {
        QuietAction(to: Text("Preview the change without bot choices"), id: "everyone.all") {
          Task { await model.keepOwn(false) }
        }
      }
      Pill(
        model.keepsOwn ? "Change the default" : "Change the default and reset bot choices",
        size: .large, id: "everyone.apply"
      ) {
        Task { await model.applyToEveryone() }
      }
      .disabled(!model.isLive).padding(.top, Space.m)
    }
    .padding(.horizontal, Space.page).padding(.top, Space.m)
  }

  private var title: LocalizedStringResource {
    "Make \(model.wanted?.name ?? "Automatic") the default?"
  }
}
