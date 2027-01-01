import Look
import SwiftUI
import XinuProtocol
import XinuSync

/// Which of the owner's agents a bot works with, and whether small work goes to a small model (R-736). The page of a
/// bot and the way to a new one show the same.
struct AgentPicks: View {
  let wish: AgentWish
  /// Nil while the Mac has not said which there are.
  let models: ModelPickerAnswer?
  let change: (AgentWish) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      Sentence {
        Text("It works with").font(Letters.message).foregroundStyle(Tint.ink)
        InlinePill(AgentWords.picked(wish.only, in: models), id: "agent.only") {
          Button(AgentWords.capital(AgentWords.any)) { pick(nil) }
          ForEach(models?.agents ?? [], id: \.profile) { agent in choices(of: agent) }
        }
      }
      if let only = wish.only {
        if let out = AgentWords.out(only, in: models) {
          Text(verbatim: out).font(Letters.second).foregroundStyle(Tint.danger)
            .accessibilityIdentifier("agent.out")
        }
        turn(
          "Others may stand in", id: "agent.elsewhere",
          line: wish.elsewhere
            ? "When it cannot answer, the models that you chose for every bot do. Those can cost money."
            : "When it cannot answer, the bot says so and nobody else is asked.",
          isOn: wish.elsewhere,
          turned: AgentWish(only: only, elsewhere: !wish.elsewhere, efficient: wish.efficient))
      }
      turn(
        "Token-efficient mode", id: "agent.efficient",
        line: wish.only?.model == nil
          ? "Quick and simple work goes to a small model, hard work to a strong one. Each answer says which."
          : "This needs more than one model to choose from.",
        isOn: wish.efficient,
        turned: AgentWish(
          only: wish.only, elsewhere: wish.elsewhere, efficient: !wish.efficient))
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  @ViewBuilder private func choices(of agent: AgentChoice) -> some View {
    let name = AgentWords.name(agent)
    Menu(agent.not.map { "\(name) (\($0.text))" } ?? name) {
      Button("Any model of it") { pick(AgentOnly(profile: agent.profile)) }
      ForEach(AgentWords.models(of: agent.profile, in: models), id: \.ref.key) { model in
        Button("Only \(model.name)") {
          pick(
            AgentOnly(
              profile: agent.profile, provider: model.ref.provider, model: model.ref.model))
        }
      }
    }
  }

  private func pick(_ only: AgentOnly?) {
    var new = wish
    new.only = only
    // With any agent there is nobody to stand in for.
    if only == nil { new.elsewhere = false }
    change(new)
  }

  /// `turned`: the whole wish once it is the other way round.
  private func turn(
    _ title: LocalizedStringKey, id: String, line: LocalizedStringKey, isOn: Bool,
    turned: AgentWish
  ) -> some View {
    Toggle(isOn: Binding(get: { isOn }, set: { if $0 != isOn { change(turned) } })) {
      VStack(alignment: .leading, spacing: Space.hair) {
        Text(title).font(Letters.message.medium).foregroundStyle(Tint.ink)
        Text(line).font(Letters.second).foregroundStyle(Tint.text2)
      }
    }
    .frame(minHeight: Size.touch).accessibilityIdentifier(id)
  }
}

enum AgentWords {
  static let any = "any agent"

  static func capital(_ words: String) -> String { PickerWords.capital(words) }

  /// "Claude", or "OpenAI (Work plan)" where the sign-in does not say whose it is.
  static func name(_ agent: AgentChoice) -> String {
    agent.name.localizedCaseInsensitiveContains(agent.vendorName)
      ? agent.name : "\(agent.vendorName) (\(agent.name))"
  }

  /// What a bot works with, as the part of a sentence that a tap changes.
  static func picked(_ only: AgentOnly?, in models: ModelPickerAnswer?) -> String {
    guard let only else { return any }
    guard let models else { return "one agent" }
    guard let agent = models.agents.first(where: { $0.profile == only.profile }) else {
      return "a sign-in that is gone"
    }
    guard let model = only.model else { return "only \(name(agent))" }
    let known = self.models(of: only.profile, in: models).first { $0.ref.model == model }
    return "only \(known?.name ?? ModelName.words(model)) of \(name(agent))"
  }

  /// Why the agent of a bot cannot answer now.
  static func out(_ only: AgentOnly, in models: ModelPickerAnswer?) -> String? {
    guard let models else { return nil }
    guard let agent = models.agents.first(where: { $0.profile == only.profile }) else {
      return "This sign-in is gone. Choose another agent."
    }
    return agent.not.map { "\(name(agent)): \($0.text)." }
  }

  static func models(of profile: AccountId, in answer: ModelPickerAnswer?) -> [PickerModel] {
    (answer?.groups ?? []).flatMap(\.models)
      .filter { $0.ref.profile == profile && ($0.isNewest || $0.isChosen) }
  }
}
