import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// Who thinks for the bots, what that costs, and how much of it is left.
struct ModelsPage: View {
  let workspace: Workspace
  let roster: RosterModel
  let stage: Stage
  let go: (Place) -> Void
  @State private var usage = Reading<Usage>()
  @State private var signIns = Reading<SignIns>()
  @State private var prices = Reading<Prices>()
  @State private var models: ModelPickerAnswer?

  var body: some View {
    SidePage("Models", id: "models") {
      VStack(alignment: .leading, spacing: Space.ten) {
        if let now = models?.now {
          Text(verbatim: now).exactly().font(Letters.lead).foregroundStyle(Tint.ink)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, Space.s).padding(.bottom, Space.s)
            .accessibilityIdentifier("models.who")
        }
        ways.padding(.horizontal, -Space.l).padding(.bottom, Space.s)
        ForEach(prices.value?.missing ?? [], id: \.self) { model in
          PriceCard(model: model, workspace: workspace, stage: stage) { await read() }
        }
        if let usage = usage.value { spent(usage) } else { waiting }
        if let all = signIns.value?.profiles, !all.isEmpty { used(all) }
        if let usage = usage.value { shares(usage) }
      }
      .padding(.horizontal, Space.l).padding(.top, Space.l)
    } buttons: {
      if usage.value != nil {
        Pill("Change the limits", .pale, size: .large, id: "models.limits") { go(.limits) }
      }
    }
    .saysDone(stage)
    .readsModels(for: .everyone, workspace, stage, into: $models)
    .rereads(workspace, stage, on: workspace.news.spending) { await read() }
  }

  private func read() async {
    async let one: Void = usage.read("/usage", of: workspace)
    async let two: Void = signIns.read("/models/usage", of: workspace)
    async let three: Void = prices.read("/prices", of: workspace)
    _ = await (one, two, three)
  }

  private var ways: some View {
    PageCards {
      PageCard("brain", "Who answers", line: PickerWords.short(models), id: "models.choose") {
        let opens = PickerSurface.route()
        Task { await stage.perform(.open(surface: opens.surface, opens.parameters), card: nil) }
      }
      PageCard("key", "Sign-ins", line: "Your plans and keys", id: "models.sign_ins") {
        go(.surface(SignInsSurface.list))
      }
    }
  }

  @ViewBuilder private var waiting: some View {
    if let problem = usage.problem {
      Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.text2)
    } else {
      ComingRows("What was spent is on its way")
    }
  }

  // MARK: What it costs

  @ViewBuilder private func spent(_ usage: Usage) -> some View {
    VStack(alignment: .leading, spacing: Space.l) {
      if let month = usage.limit(.month) {
        VStack(alignment: .leading, spacing: Space.s) {
          Text(verbatim: "\(Money.words(month.spentMicro)) this month").titleLetters()
            .foregroundStyle(Tint.ink)
          ProgressBar(Self.part(month))
          Text(verbatim: SpendingWords.left(month)).font(Letters.second)
            .foregroundStyle(Tint.text2)
          if let pace = SpendingWords.pace(month) {
            Text(verbatim: pace).font(Letters.second.medium).foregroundStyle(Tint.ink)
              .accessibilityIdentifier("models.pace")
          }
        }
        .accessibilityElement(children: .combine).accessibilityAddTraits(.words)
        .accessibilityIdentifier("models.month")
      } else {
        CardHead(
          Text("Nothing may be spent yet"), line: Text("Say how much in a day and in a month."))
      }
      if usage.byDay.contains(where: { $0.costMicro > 0 }) { DayBars(week(usage)) }
      Facts {
        ForEach(others(usage), id: \.key) { limit in
          FactRow(Text(verbatim: SpendingLimit(key: limit.key).title(name))) {
            VStack(alignment: .leading, spacing: 0) {
              Text(verbatim: SpendingWords.left(limit))
              if let pace = SpendingWords.pace(limit) {
                Text(verbatim: pace).font(Letters.small).foregroundStyle(Tint.text2)
              }
            }
          }
        }
      }
      let notes = [
        SpendingWords.overrun(usage.possibleOverrunMicro), SpendingWords.assumed(usage.assumedFree),
      ].compactMap(\.self)
      ForEach(notes, id: \.self) { note in
        Text(verbatim: note).font(Letters.small).foregroundStyle(Tint.text2)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(Space.l).ground(.card)
  }

  private static func part(_ limit: Usage.Limit) -> Double {
    limit.ceilingMicro > 0 ? Double(limit.spentMicro) / Double(limit.ceilingMicro) : 1
  }

  private func others(_ usage: Usage) -> [Usage.Limit] { usage.limits.filter { $0.key != "month" } }

  private func week(_ usage: Usage) -> [DayBars.Day] {
    usage.byDay.suffix(7).map { day in
      let date = SpendingWords.date(day.day)
      return DayBars.Day(
        id: day.day, letter: date?.formatted(.dateTime.weekday(.narrow)) ?? "",
        name: date?.formatted(.dateTime.weekday(.wide)) ?? day.day, value: Double(day.costMicro),
        words: Money.words(day.costMicro))
    }
  }

  private func name(_ bot: Slug) -> String { roster.entry(bot)?.face.name ?? Words.space(bot) }

  // MARK: Who used it

  @ViewBuilder private func shares(_ usage: Usage) -> some View {
    if !usage.byBot.isEmpty {
      GroupLabel("By bot", note: "this month").padding(.horizontal, -Space.l)
      ForEach(usage.byBot, id: \.bot) { share in
        ListRow(Text(verbatim: name(share.bot))) {
          Avatar(
            roster.entry(share.bot)?.face ?? BotFace(slug: share.bot, name: name(share.bot)),
            size: Size.Avatar.list)
        } end: {
          Text(verbatim: Money.words(share.costMicro)).monospacedDigit()
        }
        .padding(.horizontal, -Space.l).accessibilityElement(children: .combine)
      }
    }
    if !usage.byAutomation.isEmpty {
      GroupLabel("By routine", note: "this month").padding(.horizontal, -Space.l)
      ForEach(Array(usage.byAutomation.enumerated()), id: \.offset) { _, share in
        ListRow(
          Text(verbatim: SpendingLimit.routine(share.automation)),
          line: Text(verbatim: name(share.bot))
        ) {
          Tile("arrow.triangle.2.circlepath")
        } end: {
          Text(verbatim: Money.words(share.costMicro)).monospacedDigit()
        }
        .padding(.horizontal, -Space.l).accessibilityElement(children: .combine)
      }
    }
    if let asked = usage.askedMost {
      VStack(alignment: .leading, spacing: Space.m) {
        CardHead(
          Text("This rule asked you \(SpendingWords.times(asked.count)) this week"),
          line: Text(MarkedText.attributed(asked.words.firstUpper)))
        Pill("Change this rule", .pale, id: "models.rule") { change(asked) }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(Space.l).ground(.card).accessibilityIdentifier("models.asked_most")
    }
  }

  /// A rule is changed by saying so. The words stand ready in the talk with its bot, and the owner sends them.
  private func change(_ asked: Usage.Asked) {
    Task {
      do { if let thread = try await roster.offer(toChange: asked) { go(.thread(thread)) } } catch {
        stage.problem = Words.problem(error)
      }
    }
  }

  // MARK: The sign-ins

  @ViewBuilder private func used(_ all: [SignIns.SignIn]) -> some View {
    GroupLabel("What is left").padding(.horizontal, -Space.l)
    ForEach(all, id: \.profile) { signIn in
      SignInCard(signIn: signIn, workspace: workspace, stage: stage) { await read() }
    }
  }
}

/// One sign-in: its name, what is left of it, and what the owner paid in ahead.
private struct SignInCard: View {
  let signIn: SignIns.SignIn
  let workspace: Workspace
  let stage: Stage
  let done: () async -> Void
  @State private var asks = false
  @State private var typed = ""

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      CardHead(
        Text(verbatim: signIn.label),
        line: Text(verbatim: SpendingWords.left(of: signIn, now: workspace.now())))
      if signIn.paidBy == "request" {
        if asks {
          AmountEntry("How much did you pay in?", text: $typed, id: "credit.\(signIn.provider)") {
            Task {
              guard let micro = Money.micro(typed) else { return }
              do {
                try await workspace.tell(credit: micro, at: signIn.provider)
                (typed, asks) = ("", false)
                await done()
              } catch { stage.problem = Words.problem(error) }
            }
          }
        } else {
          QuietAction(to: Text("I paid in credit"), id: "credit.\(signIn.provider).open") {
            asks = true
          }
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(Space.l).ground(.card)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("signin.\(signIn.provider)")
  }
}

/// A model that costs an unknown amount, so nothing may ask it.
private struct PriceCard: View {
  let model: Prices.Missing
  let workspace: Workspace
  let stage: Stage
  let done: () async -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      CardHead(
        Text("What does \(ModelName.words(model.model)) cost?"),
        line: Text(PriceFields.why(SpendingWords.provider(model.provider))))
      PriceFields { input, output in
        do {
          try await workspace.tell(price: input, output, of: model)
          await done()
        } catch { stage.problem = Words.problem(error) }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(Space.l).ground(.card)
    .accessibilityElement(children: .contain).accessibilityIdentifier("price.missing")
  }
}

/// The two numbers of a price list, in millionths of a dollar for a million tokens.
struct PriceFields: View {
  let tell: (_ input: Int, _ output: Int) async -> Void
  @State private var input = ""
  @State private var output = ""

  init(tell: @escaping (_ input: Int, _ output: Int) async -> Void) { self.tell = tell }

  static func why(_ company: String) -> LocalizedStringKey {
    "\(company) does not say, so your bots cannot use it. The price list there has two numbers for a million tokens."
  }

  var body: some View {
    TextField("What goes in, in dollars", text: $input).amountEntry().entryLook()
      .accessibilityIdentifier("price.in")
    AmountEntry("What comes out, in dollars", text: $output, id: "price.out") {
      Task {
        guard let input = Money.micro(input), let output = Money.micro(output) else { return }
        await tell(input, output)
      }
    }
  }
}

/// A field for dollars with its one button.
struct AmountEntry: View {
  private let words: LocalizedStringKey
  @Binding private var text: String
  private let id: String
  private let done: () -> Void

  init(
    _ words: LocalizedStringKey, text: Binding<String>, id: String, done: @escaping () -> Void
  ) {
    self.words = words
    _text = text
    self.id = id
    self.done = done
  }

  var body: some View {
    HStack(spacing: Space.s) {
      TextField(words, text: $text).amountEntry().entryLook()
        .accessibilityIdentifier("\(id).field")
      Pill("Keep", id: "\(id).keep", action: done).disabled(Money.micro(text) == nil)
    }
  }
}
