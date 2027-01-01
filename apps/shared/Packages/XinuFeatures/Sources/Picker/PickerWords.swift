import Foundation
import XinuCards
import XinuCompat
import XinuProtocol

/// The words of the picker, of the bounds of Automatic and of the sign-ins (R-563).
enum PickerWords {
  static let cent = 10_000
  static let dollar = 1_000_000

  /// "about 4 cents an answer". Nobody knows it better before the answer is there.
  static func price(ofAnswer micro: Int) -> String {
    if micro == 0 { return "free" }
    if micro < cent { return "less than a cent an answer" }
    if micro >= dollar { return "about \(amount(micro)) an answer" }
    let cents = Int((Double(micro) / Double(cent)).rounded())
    return cents == 1 ? "about 1 cent an answer" : "about \(cents) cents an answer"
  }

  /// "$6.00"
  static func amount(_ micro: Int) -> String {
    (Double(micro) / Double(dollar)).formatted(
      .currency(code: "USD").presentation(.narrow).precision(.fractionLength(2)))
  }

  /// What a model is good for and what it costs, or why it cannot be used now.
  static func line(_ model: PickerModel) -> String {
    let cost = price(model)
    let what =
      model.not.map { not in
        // What it costs has to be read before it is allowed.
        guard not.help == .allow, let cost else { return not.text }
        return "\(capital(cost)). \(not.text)"
      } ?? joined(good(model.goodFor), cost)
    // The same model stands in the list once for each sign-in that has it.
    return joined(model.signIn, what, model.seesPictures ? nil : "cannot see pictures")
  }

  private static func price(_ model: PickerModel) -> String? {
    model.paid == .plan ? "on your plan" : model.answerMicro.map(price(ofAnswer:))
  }

  static func line(_ family: AutomaticFamily) -> String {
    let what = joined(good(family.goodFor), family.answerMicro.map(price(ofAnswer:)))
    guard family.needsSignature else { return what }
    return what.isEmpty ? "Off until you allow it" : "\(what). Off until you allow it"
  }

  private static func good(_ words: String?) -> String? {
    words.map(capital)
  }

  static func capital(_ words: String) -> String {
    words.prefix(1).uppercased() + words.dropFirst()
  }

  private static func joined(_ parts: String?...) -> String {
    parts.compactMap(\.self).filter { !$0.isEmpty }.joined(separator: " · ")
  }

  /// How a group is paid, at the end of its name.
  static func paid(_ group: PickerGroup) -> String? {
    switch (group.paid.contains(.plan), group.paid.contains(.use)) {
    case (true, true): "On your plan and by use"
    case (true, false): "On your plan"
    case (false, true): "Paid by use"
    case (false, false): nil
    }
  }

  /// What answers at a place, in the one or two words that a pill or a card has room for.
  static func short(_ answer: ModelPickerAnswer?) -> String {
    guard let answer else { return "Model" }
    if answer.groups.isEmpty { return "No model yet" }
    if answer.automatic.isChosen {
      // A bot that is kept to an agent leaves only the models of that one to choose from.
      let only = answer.agent?.only?.profile
      return answer.agents.first { $0.profile == only }.map(AgentWords.name) ?? "Automatic"
    }
    let models = answer.groups.lazy.flatMap(\.models)
    // While the chosen one is out, another one answers.
    return (models.first(where: \.answersNow) ?? models.first(where: \.isChosen))?.name ?? "Model"
  }

  // MARK: What was chosen

  /// `model` is nil when it is left to Automatic.
  static func chosen(_ model: String?, for whom: String) -> String {
    guard let model else { return "\(whom) leaves it to Automatic from now on." }
    return "\(whom) uses \(model) from now on."
  }

  static func line(_ line: EveryonePreview.Line, isAlone: Bool) -> String {
    let who = isAlone ? line.name : "\(line.name) in \(line.space)"
    let (from, to) = (line.from ?? "no model", line.to ?? "no model")
    if let blocked = line.blocked {
      return from == to
        ? "\(who) stays with \(from): \(blocked)." : "\(who) gets \(to) instead: \(blocked)."
    }
    if let keeps = line.keeps {
      return
        "\(who) keeps \(to), \(keeps == "space" ? "the choice of its space" : "its own choice")."
    }
    return from == to ? "\(who) has it already." : "\(who): \(from) → \(to)"
  }

  static func talks(_ count: Int) -> String? {
    switch count {
    case 0: nil
    case 1: "1 chat keeps its own model."
    default: "\(count) chats keep their own model."
    }
  }

  // MARK: The bounds

  /// "$6.00, 60% of the day’s limit"
  static func careful(_ state: AutomaticState) -> String {
    guard let from = state.carefulFromMicro else { return "no amount" }
    guard let limit = state.dayLimitMicro, limit > 0 else { return amount(from) }
    let part = Percent.words(part: Double(from) / Double(limit))
    return "\(amount(from)), \(part) of the day’s limit"
  }

  /// Whom Automatic asks first when the owner has named nobody: "It asks … first."
  static func first(hasPlan: Bool) -> String { hasPlan ? "your plans" : "the oldest sign-in" }

  // MARK: The sign-ins

  /// What an account has left, and until that is known how the sign-in stands.
  static func line(_ signIn: ModelSignIn) -> String {
    guard let account = signIn.account else { return signIn.text }
    switch signIn.state {
    case .works, .limit, .paused: return capital(account.words)
    default: return signIn.text
    }
  }

  static func role(_ account: ModelAccountUse?) -> LocalizedStringResource? {
    switch account?.role {
    case .active?: "Active"
    case .backup?: "Backup"
    default: nil
    }
  }

  /// "This month: 42 requests, 1.2M tokens read and 80K written, $3.10."
  static func month(_ account: ModelAccountUse) -> String {
    guard account.requests > 0 else { return "Not used this month." }
    let count = { (number: Int) in
      number.formatted(.number.notation(.compactName).locale(Locale(identifier: "en_GB")))
    }
    let asked = account.requests == 1 ? "1 request" : "\(count(account.requests)) requests"
    let cost = account.costMicro > 0 ? ", \(amount(account.costMicro))" : ""
    return
      "This month: \(asked), \(count(account.inputTokens)) tokens read and \(count(account.outputTokens)) written\(cost)."
  }

  /// When the company is expected to end the sign-in.
  static func ends(_ account: ModelAccountUse, now: Date) -> String? {
    guard let at = account.authExpiresAt, at > now.millis else { return nil }
    return "Its sign-in ends \(ConnectionWords.day(Date(millis: at)))."
  }

  /// What stands on the card that leads to the sign-ins.
  static func signIns(_ accounts: ModelAccounts?) -> String {
    guard let accounts, accounts.groups.contains(where: { $0.maySwitch && $0.accounts.count > 1 })
    else { return "Your plans and keys" }
    let count = accounts.groups.reduce(0) { $0 + $1.accounts.count }
    let how = accounts.switching == .automatic ? "automatic" : "manual"
    return "\(count) accounts, \(how) switching"
  }

  static func accessTitle(_ signIn: ModelSignIn) -> String {
    let name = signIn.paid == .plan ? "your \(signIn.label)" : signIn.label
    return "Where can bots use \(name)?"
  }

  /// Only shorten the known declaration. A change in the company's terms must reach the owner intact.
  static func billing(_ ask: String) -> (title: String, line: String?) {
    let credits = """
      The automatic reload of credits is off in my account (Settings, then Usage), and no balance of bought credits is \
      left in it, so this plan never costs more than its price
      """
    guard ask == credits else { return (ask, nil) }
    return (
      "Credit auto-reload is off and I have no paid credits left.",
      "I pay only the plan price. Check Settings, then Usage."
    )
  }

  /// Where it leads and whose it is, in a sentence. A name that the owner gave can be that of any company, so an address that
  /// the Mac does not know is always said.
  static func whose(_ signIn: ModelSignIn, saysCompany: Bool = false) -> String? {
    let company =
      saysCompany && signIn.paid == .plan && !signIn.label.hasPrefix(signIn.vendorName)
      ? signIn.vendorName : nil
    let place = (signIn.address ?? company).map { " at \($0)" } ?? ""
    let who = signIn.email.map { " as \($0)" } ?? ""
    let plan = signIn.plan.map { ", with the plan \($0)" } ?? ""
    let whole = place + who + plan
    guard !whole.isEmpty else { return nil }
    if signIn.email != nil { return "Signed in\(place)\(who)\(plan)." }
    return (place.isEmpty ? "It is the plan \(signIn.plan ?? "")" : "It is\(place)\(plan)") + "."
  }

  /// Who may use it, and for what. Nil while nothing answers through it.
  static func use(_ signIn: ModelSignIn) -> String? {
    guard signIn.state == .works || signIn.state == .limit || signIn.state == .paused else {
      return nil
    }
    let models = signIn.models.map { $0 == 1 ? " with 1 model" : " with \($0) models" } ?? ""
    guard signIn.mayBeUsed else { return "None of your bots may use it yet." }
    let list = { (all: [String]) in
      all.formatted(.list(type: .and).locale(Locale(identifier: "en_GB")))
    }
    let spaces = (signIn.spaces ?? []).map { Words.space($0) }
    let when = signIn.paid == .plan ? " when you write, not in routines" : ""
    let chosen = signIn.usedBy.flatMap { $0.isEmpty ? nil : " \(list($0)) chose it." } ?? ""
    return "It answers in \(list(spaces))\(models)\(when).\(chosen)"
  }

  static func opens(_ count: Int) -> String {
    count == 1 ? "It opens 1 model." : "It opens \(count) models."
  }

  static func removal(_ signIn: ModelSignIn) -> String {
    let after =
      signIn.paid == .plan
      ? "It is not used any more. Your Mac signs out at \(signIn.vendorName), and tries for a day if nobody answers there."
      : signIn.keyName == nil ? "It is not used any more." : "Your Mac deletes the key."
    guard let bots = signIn.usedBy, !bots.isEmpty else { return after }
    let names = bots.formatted(.list(type: .and).locale(Locale(identifier: "en_GB")))
    let what = signIn.paid == .plan ? "plan" : signIn.keyName == nil ? "sign-in" : "key"
    let use = bots.count == 1 ? "uses" : "use"
    let who = bots.count == 1 ? "the bot" : "they"
    return """
      \(after) \(names) \(use) this \(what) and will switch to another allowed model if available. \
      Without one, \(who) can’t answer.
      """
  }
}
