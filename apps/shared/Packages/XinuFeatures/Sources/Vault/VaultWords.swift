import Foundation
import Look
import XinuCompat
import XinuProtocol
import XinuSigning
import XinuStore
import XinuSync

enum VaultGroup: CaseIterable {
  case logins, cards, papers

  init(_ kind: VaultKind) {
    self =
      switch kind {
      case .login: .logins
      case .card, .bank: .cards
      default: .papers
      }
  }

  /// What stands over these items.
  func title(_ items: [VaultItem]) -> String {
    switch self {
    case .logins: "Logins"
    case .cards: items.contains { $0.kind == .bank } ? "Cards and banks" : "Cards"
    case .papers: "Papers and codes"
    }
  }
}

/// What the app says about an item of the vault and about what bots may do with it. Every line is made of the item's own
/// bots, places and limits (R-326).
enum VaultWords {
  /// Until the recovery key opens the vault as well (L81b, which takes this line away) only the devices of the owner do,
  /// so nothing real may lie in it. It stands over the list and wherever something secret is typed.
  static let notYet: String? =
    "Don’t save real passwords or cards yet: if this \(Compat.deviceWord) is lost or its "
    + (Compat.isPhone ? "Face ID changes" : "fingerprints change")
    + ", nobody can open them again."

  static let notInTryOut =
    "A try-out has no vault. This can be filled in only in your real Xinu Bot."

  static func onceSteps(_ company: String) -> String {
    "Sign in on the page that opens. It then shows a code. Paste it here: it goes only to the program of \(company) in your bot’s own Mac. It is not kept, and no bot sees it."
  }
  static let onceGiven = "You have signed in. The sign-in stays in your bot’s own Mac."
  static func keySteps(_ company: String) -> String {
    "Paste your key for \(company). Your Mac keeps it and adds it to the requests of this system to \(company) alone. No bot sees it."
  }
  static let keyGiven = "Your Mac has this key. The system goes on by itself."

  // MARK: An item

  static func kind(_ kind: VaultKind) -> String {
    switch kind {
    case .login: "Login"
    case .card: "Card"
    case .identity: "Identity number"
    case .bank: "Bank account"
    case .wifi: "Wi-Fi"
    case .code: "Code"
    case .licence: "Licence key"
    case .key: "Access key"
    case .recovery: "Recovery codes"
    case .note: "Note"
    case .address: "Address"
    case .membership: "Member number"
    case .unknown: "Something else"
    }
  }

  static func field(_ name: String) -> String {
    switch name {
    case "password": "Password"
    // The end of the password was in doubt, and this is the other reading of it.
    case "longer": "Password, longer reading"
    // With a hyphen that does not break.
    case "seed": "Sign\u{2011}in code"
    case "recovery", "codes": "Recovery codes"
    case "user": "User name"
    case "number": "Number"
    case "code": "Code"
    case "pin": "PIN"
    case "expiry": "Expiry date"
    case "routing": "Routing number"
    case "network": "Network"
    case "key": "Key"
    case "text": "Text"
    case "file": "File"
    default: name.prefix(1).uppercased() + name.dropFirst()
    }
  }

  /// What to type into a field. The code itself is new every half minute, and only its key can be kept.
  static func entry(_ name: String) -> String {
    name == "seed" ? "Setup key for sign-in codes" : field(name)
  }

  static func face(_ item: VaultItem) -> VaultFace.Kind {
    face(item.kind, item.title, site: site(item))
  }

  static func face(_ kind: VaultKind, _ title: String, site: String? = nil) -> VaultFace.Kind {
    switch kind {
    case .login: .login(title, site: site)
    case .card, .bank: .card
    case .identity: .paper
    case .wifi, .code, .key, .licence, .recovery: .code
    default: .form
    }
  }

  /// The first site of an item.
  static func site(_ item: VaultItem) -> String? { item.places.lazy.compactMap(host).first }

  static func host(_ place: VaultPlace) -> String? {
    if case .site(let site) = place { URL(string: site.origin)?.host() } else { nil }
  }

  static func hint(_ item: VaultItem) -> String {
    if let user = item.hint.user { return user }
    let ending = item.hint.ending.map { "ending \($0)" }
    let brand = item.hint.brand == item.title ? nil : item.hint.brand
    let line = [brand, ending].compactMap(\.self).joined(separator: " ")
    return line.isEmpty ? kind(item.kind) : line
  }

  /// Under the title on the page of the item: where it belongs, and of a card what tells it from another.
  static func line(_ item: VaultItem) -> String? {
    guard item.kind == .card else {
      let ending = item.hint.ending.map { "ending \($0)" }
      let line = [ending, site(item).flatMap { $0 == item.title ? nil : $0 }].compactMap(\.self)
      return line.isEmpty ? nil : line.joined(separator: ", ")
    }
    let date = item.fields.first { $0.name == "expiry" }?.value
    return [hint(item), date.map { "valid to \($0)" }].compactMap(\.self).joined(separator: ", ")
  }

  static func matches(_ item: VaultItem, _ words: String) -> Bool {
    ([item.title, kind(item.kind)] + item.places.compactMap(host)).contains {
      $0.localizedStandardContains(words)
    }
  }

  /// The line of the card on the owner's own page.
  static func summary(_ content: VaultContent) -> String {
    guard content.isRead else { return "Passwords, cards and codes" }
    let open = content.items.count { $0.choice == .always }
    let items =
      switch content.items.count {
      case 0: "Nothing in it yet."
      case 1: "1 item."
      case let count: "\(count) items."
      }
    return open == 0 ? items : "\(items) Bots may use \(open) without asking."
  }

  // MARK: The choice

  static let choices: [VaultChoice] = [.always, .ask, .never]

  static func word(_ choice: VaultChoice) -> String {
    switch choice {
    case .always: "Always"
    case .ask: "Ask me"
    case .never, .unknown: "Never"
    }
  }

  /// The word in the list. A choice that lets bots do less holds only once Xinu Host has it (rule 19).
  static func state(_ item: VaultItem) -> String {
    item.closing == true ? "Closing…" : word(item.choice)
  }

  static let closing =
    "Closing… Your Mac has not answered yet, so until then a bot may still use this. It closes by itself as soon as it does."

  /// A part of the sentence that says what bots may do. The three others can be tapped.
  enum Part: Equatable {
    case words(String)
    case bots(String)
    case limit(String)
    case place(String)

    var text: String {
      switch self {
      case .words(let text), .bots(let text), .limit(let text), .place(let text): text
      }
    }
  }

  /// `all`: every bot and every place by name, for the prompt that signs it.
  static func sentence(
    _ kind: VaultKind, _ wish: VaultWish, all: Bool = false, name: (Slug) -> String
  ) -> [Part] {
    let who =
      all && !wish.everyBot && !wish.bots.isEmpty
      ? wish.bots.map(name).formatted(.list(type: .and)) : bots(wish, name)
    switch wish.choice {
    case .never, .unknown: return [.words("Only you can open this. Bots can’t use it.")]
    case .ask: return [.words("\(who) \(isOne(wish) ? "asks" : "ask") each time.")]
    case .always:
      let spots = spots(wish)
      let spot = Part.place(
        all && !spots.isEmpty
          ? spots.map(self.name).formatted(.list(type: .and)) : place(spots))
      return
        switch kind
      {
      case .login where spots.allSatisfy({ origin($0) != nil }):
        [.bots(who), .words("can sign in at"), spot, .words("without asking.")]
      case .card:
        [
          .bots(who), .words("can pay"), .limit(limit(wish.limit)), .words("at"), spot,
          .words("without asking."),
        ]
      default:
        [
          .bots(who), .words(act(wish.places.first)), spot,
          .words("without asking."),
        ]
      }
    }
  }

  /// What bots do with it there.
  private static func act(_ place: VaultPlace?) -> String {
    switch place {
    case .person: "can send it to"
    case .document: "can write it into"
    case .reader: "can have it read by"
    case .site, .service, .command, nil: "can use it at"
    }
  }

  /// For the prompt that keeps an item with a new value on "Always".
  static func again(_ item: VaultItem, name: (Slug) -> String) -> String {
    let wish = VaultWish(of: item)
    return "\(item.title) has a new value. "
      + plain(sentence(item.kind, wish, all: true, name: name))
  }

  // MARK: What only one device sees (R-691)

  static let savedElsewhere =
    "It belongs to something that only another of your devices can show. You find it in the vault there."
  static let savedUnseen =
    "It belongs to something that none of your devices can show now. The vault can show it on all of them again, with one \(Compat.isPhone ? "Face ID" : "Touch ID")."
  /// Nobody could count what goes out of sight. The device may go all the same.
  static func notCounted(on device: String) -> String {
    "It is not known now whether something in your vault can be seen only on \(device). What is in the vault stays saved, and the vault then says how many things none of your devices shows."
  }
  static func onlyThere(_ count: Int) -> String { only(count, on: "that device") }
  static func onlyHere(_ count: Int) -> String { only(count, on: "this \(Compat.deviceWord)") }
  private static func only(_ count: Int, on device: String) -> String {
    "\(count == 1 ? "One thing" : "\(count) things") in your vault can be seen only on \(device)"
  }
  static func afterRemoval(_ count: Int) -> String {
    let them = count == 1 ? "it" : "them"
    return
      "Once the device is removed, no other shows \(them). \(count == 1 ? "It stays" : "They stay") saved, and you can show \(them) on your other devices from the vault."
  }

  static func plain(_ parts: [Part]) -> String { parts.map(\.text).joined(separator: " ") }

  static func bots(_ wish: VaultWish, _ name: (Slug) -> String) -> String {
    guard !wish.everyBot, let first = wish.bots.first else {
      return wish.everyBot ? "Every bot" : "No bot"
    }
    return counted(name(first), wish.bots.count)
  }

  private static func isOne(_ wish: VaultWish) -> Bool { wish.everyBot || wish.bots.count < 2 }

  static let noPlace = "Add a place"

  static func place(_ places: [VaultPlace]) -> String {
    places.first.map { counted(name($0), places.count) } ?? noPlace
  }

  /// Where bots may use it without asking. Of a card whose limit names shops, only those count.
  static func spots(_ wish: VaultWish) -> [VaultPlace] {
    guard let shops = wish.limit?.shops else { return wish.places }
    return wish.places.filter { origin($0).map(shops.contains) ?? false }
  }

  /// The address of a site as it is signed.
  static func origin(_ place: VaultPlace) -> String? {
    if case .site(let site) = place { site.origin } else { nil }
  }

  /// An address without `https://`. What is unusual about it stays: `http://` and another port.
  static func name(_ place: VaultPlace) -> String {
    switch place {
    case .site(let site): address(site.origin)
    case .person(let person): person.handle
    case .service(let service): address(service.origin)
    case .command(let command): self.command(command)
    case .document(let document): document.name
    case .reader(let reader): reader.name.isEmpty ? reader.provider : reader.name
    }
  }

  /// With where it starts and how many folders it may read, for "Always" holds for these alone.
  private static func command(_ place: CommandPlace) -> String {
    let folders = place.folders?.count ?? 0
    return [
      place.prefix.joined(separator: " "), place.cwd.map { "in \($0)" },
      folders == 0 ? nil : "with \(folders) \(folders == 1 ? "folder" : "folders")",
    ].compactMap(\.self).joined(separator: " ")
  }

  static func address(_ origin: String) -> String {
    origin.hasPrefix("https://") ? String(origin.dropFirst("https://".count)) : origin
  }

  /// All that "Allow" signs, each with whether it is new since the owner last signed for this item (VK-7).
  struct Signs: Equatable {
    struct Line: Equatable {
      let name: String
      let isNew: Bool
    }
    let places: [Line]
    let bots: [Line]
    /// The shops of a card's limit, where they are not just its places.
    var shops: [Line] = []
  }

  /// Nil when the sentence says it all: one place and one name, and nothing new.
  static func signs(
    _ wish: VaultWish, since last: VaultSignedScope?, name: (Slug) -> String
  ) -> Signs? {
    let places = wish.places.map { place in
      Signs.Line(name: self.name(place), isNew: last.map { !$0.places.contains(place) } ?? false)
    }
    let bots =
      wish.everyBot
      ? [Signs.Line(name: "Every bot, later ones too", isNew: last.map { !$0.everyBot } ?? false)]
      : wish.bots.map { bot in
        Signs.Line(
          name: name(bot), isNew: last.map { !$0.everyBot && !$0.bots.contains(bot) } ?? false)
      }
    let named = wish.limit?.shops ?? []
    let shops =
      Set(named) == Set(wish.places.compactMap(origin))
      ? [] : named.map { Signs.Line(name: address($0), isNew: false) }
    let isShort =
      places.count < 2 && bots.count < 2 && shops.isEmpty
      && !(places + bots).contains(where: \.isNew)
    return isShort && !wish.everyBot ? nil : Signs(places: places, bots: bots, shops: shops)
  }

  private static func counted(_ first: String, _ count: Int) -> String {
    switch count {
    case ...1: first
    case 2: "\(first) and 1 other"
    default: "\(first) and \(count - 1) others"
    }
  }

  /// Said while "Always" is being picked, and never again (rule 20). Nothing is refused.
  static func risk(_ item: VaultItem) -> String? {
    switch item.kind {
    case .card, .bank: return "A mistake could cost you money."
    case .login:
      let hosts = item.places.compactMap(host)
      let isMain = hosts.contains { host in
        accounts.contains { host == $0 || host.hasSuffix(".\($0)") }
      }
      return isMain ? "Whoever has this account can reset your others." : nil
    default: return nil
    }
  }

  /// Where most people have the mail that everything else hangs on, and the Apple Account.
  private static let accounts = [
    "apple.com", "icloud.com", "google.com", "gmail.com", "outlook.com", "live.com", "yahoo.com",
    "proton.me", "fastmail.com", "gmx.net", "web.de",
  ]

  // MARK: Money

  /// What a card starts with on "Always": 100 for one purchase and 500 for a month, in the money of the owner's region.
  static func firstLimit(_ currency: String = Locale.current.currency?.identifier ?? "EUR")
    -> CardLimit
  {
    CardLimit(perPurchase: 100 * unit(currency), perMonth: 500 * unit(currency), currency: currency)
  }

  static func limit(_ limit: CardLimit?) -> String {
    guard let limit else { return "any amount" }
    let one = limit.perPurchase.map { "up to \(money($0, limit.currency))" }
    let month = limit.perMonth.map { "\(money($0, limit.currency)) a month" }
    return switch (one, month) {
    case (let one?, let month?): "\(one), \(month)"
    case (let one?, nil): one
    case (nil, let month?): "up to \(month)"
    case (nil, nil): "any amount"
    }
  }

  /// Said once beside the limits of a card (R-323, point 3).
  static let repeating =
    "A charge that repeats asks you first. After that the shop takes it by itself, and these limits don’t stop it."

  static func money(_ amount: Int, _ currency: String) -> String {
    let value = Decimal(amount) / Decimal(unit(currency))
    let style = Decimal.FormatStyle.Currency(code: currency)
    let isWhole = amount % unit(currency) == 0
    return value.formatted(isWhole ? style.precision(.fractionLength(0)) : style)
  }

  /// How many of the smallest unit make one.
  static func unit(_ currency: String) -> Int { CardLimit.unit(currency) }

  /// A sum of a purchase in the one form that the Mac writes it too: "1,218.40 EUR".
  static func sum(_ payment: Payment) -> String {
    let one = unit(payment.currency)
    let digits = String(one).count - 1
    let whole = String(payment.total / one)
    let groups = whole.enumerated().map { at, digit in
      at > 0 && (whole.count - at).isMultiple(of: 3) ? ",\(digit)" : "\(digit)"
    }.joined()
    let rest = String(payment.total % one)
    let part =
      digits == 0 ? "" : "." + String(repeating: "0", count: digits - rest.count) + rest
    return "\(groups)\(part) \(payment.currency)"
  }

  // MARK: What bots did

  static func use(_ item: VaultItem, now: Date) -> String {
    guard let last = item.lastUse else {
      // Where it was is not said here: another device has the talk, or it was purged.
      return switch item.uses {
      case 0: "No bot has used this."
      case 1: "Used once."
      default: "Used \(item.uses) times."
      }
    }
    let when = VaultWords.when(last.at, now: now)
    return item.uses == 1
      ? "Used once, at \(last.place) \(when)."
      : "Used \(item.uses) times, last at \(last.place) \(when)."
  }

  static func when(_ time: Millis, now: Date) -> String {
    Date(millis: time).formatted(.relative(presentation: .named, unitsStyle: .wide))
  }

  static func end(_ use: VaultUse) -> String {
    let amount = use.amount.flatMap { amount in use.currency.map { money(amount, $0) } }
    return switch use.end {
    case .notPaid: "Not paid"
    case .failed: "Did not work"
    case .notKnown: "Not known"
    case .pending: amount.map { "\($0), pending" } ?? "Pending"
    case .done, .unknown: amount ?? "Done"
    }
  }

  /// The sum of what was paid or is on its way in this month: of the very rows that stand below it.
  static func thisMonth(_ log: [VaultUse], now: Date, calendar: Calendar = .current) -> [String] {
    var sums: [String: Int] = [:]
    for use in month(log, now: now, calendar: calendar)
    where use.end == .done || use.end == .pending {
      if let amount = use.amount, let currency = use.currency {
        sums[currency, default: 0] += amount
      }
    }
    return sums.sorted { $0.key < $1.key }.map { money($0.value, $0.key) }
  }

  static func month(_ log: [VaultUse], now: Date, calendar: Calendar = .current) -> [VaultUse] {
    log.filter { calendar.isDate(Date(millis: $0.at), equalTo: now, toGranularity: .month) }
  }

  // MARK: A value

  /// As it is printed on the card: groups of four.
  static func grouped(_ field: String, _ kind: VaultKind, _ value: String) -> String {
    let digits = value.filter { !$0.isWhitespace && $0 != "-" }
    guard kind == .card, field == "number", digits.allSatisfy(\.isNumber) else { return value }
    return stride(from: 0, to: digits.count, by: 4).map { start in
      String(digits.dropFirst(start).prefix(4))
    }.joined(separator: " ")
  }

  /// Over a value that is not the present one.
  static func earlier(_ earlier: ShownItem.Earlier) -> String {
    let from = earlier.since.map { ", from \($0.formatted(.dateTime.day().month(.wide).year()))" }
    return
      "This is an earlier one\(from ?? ""). The present one needs a connection to your Mac."
  }

  static func pictures(_ shown: Set<DeviceFacts.Picture> = DeviceFacts.picturesThatShow) -> String?
  {
    guard !shown.isEmpty else { return nil }
    return
      "Screenshots and screen sharing can show this. Look who else sees your screen."
  }

  // MARK: Typing one in

  struct FieldRow: Equatable, Identifiable {
    let name: String
    let isSecret: Bool
    var id: String { name }
  }

  /// The fields that Xinu Bot knows for each kind, the usual ones first.
  static func fields(_ kind: VaultKind) -> [FieldRow] {
    let (plain, secret): ([String], [String]) =
      switch kind {
      case .login: (["user"], ["password", "seed"])
      case .card: (["expiry"], ["number", "code", "pin"])
      case .bank: (["routing"], ["number", "pin"])
      case .wifi: (["network"], ["password"])
      case .identity: (["expiry"], ["number"])
      case .membership: ([], ["number"])
      case .code: ([], ["code"])
      case .licence, .key: ([], ["key"])
      case .recovery: ([], ["codes"])
      case .address: (["text"], [])
      case .note, .unknown: ([], ["text"])
      }
    let known = plain.map { FieldRow(name: $0, isSecret: false) }
    let hidden = secret.map { FieldRow(name: $0, isSecret: true) }
    return kind == .login || kind == .wifi ? known + hidden : hidden + known
  }

  /// What the app Passwords can fill into this field of a login. It has no seed for codes to give away.
  static func loginEntry(_ field: String) -> LoginEntry? {
    switch field {
    case "user": .username
    case "password": .password
    default: nil
    }
  }

  /// "https://Shop.example/basket" and "shop.example" are the same place. Nil when it is no site that can be kept.
  static func origin(_ typed: String) -> String? { try? Origin.of(typed).get() }

  /// Said while the address is typed, once there is something to say.
  static func siteNote(_ typed: String) -> String? {
    switch Origin.of(typed) {
    case .failure(.notProtected):
      "http:// is open on the way, so others could read a password there. It works only for something in your home network. Use https:// here."
    case .success(let origin) where origin.hasPrefix("http://"):
      "This address is not protected. Whoever is in your home network could read along."
    case .success(let origin) where origin.contains("xn--"):
      "This address has foreign letters. For the internet it is \(address(origin))."
    case .success, .failure(.noSite): nil
    }
  }

  // MARK: What a bot asks for

  static func asks(_ bot: String, _ why: String) -> String {
    "\(bot) asks: “\(insideQuotes(why))”"
  }

  private static let singleMarks = Set("'‘’‚‛′`´ʹʼ")
  private static let doubleMarks = Set("\"“”„‟«»‹›〝〞〟＂❝❞″‶ʺˮ˝״")

  /// The reason of a bot cannot end its own quotation marks, or what follows would read as if it were ours (VK-12). Two
  /// single marks look like a double one. `insideQuotes` in the daemon does the same.
  static func insideQuotes(_ why: String) -> String {
    var (text, marks) = ("", "")
    func close() {
      let isEnd = marks.count > 1 || marks.contains(where: doubleMarks.contains)
      text += isEnd ? "’" : marks
      marks = ""
    }
    for sign in why {
      if singleMarks.contains(sign) || doubleMarks.contains(sign) {
        marks.append(sign)
      } else {
        close()
        text.append(sign)
      }
    }
    close()
    return text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
  }

  /// What stays hidden and what does not, for just the fields of this form.
  static func whatBotsSee(_ kind: VaultKind, _ fields: [FieldRow]) -> String {
    func inWords(_ fields: [FieldRow]) -> String {
      fields.map { "the \(lowered($0.name))" }.formatted(.list(type: .and))
    }
    let (hidden, plain) = (fields.filter(\.isSecret), fields.filter { !$0.isSecret })
    let hasEnd = showsEnd.contains(kind) && hidden.contains { $0.name == "number" }
    let seen = [
      plain.isEmpty ? nil : inWords(plain), hasEnd ? "the last four signs of the number" : nil,
    ].compactMap(\.self)
    let stays = hidden.count == 1 && hidden[0].name != "codes" ? "stays" : "stay"
    return [
      hidden.isEmpty
        ? nil
        : inWords(hidden).prefix(1).uppercased() + inWords(hidden).dropFirst()
          + " \(stays) hidden from bots.",
      seen.isEmpty ? nil : "They see \(seen.formatted(.list(type: .and))).",
    ].compactMap(\.self).joined(separator: " ")
  }
  /// Kinds whose number shows its end in the list, and in what a bot reads.
  private static let showsEnd: Set<VaultKind> = [.card, .bank, .identity, .membership]

  private static func lowered(_ field: String) -> String {
    let name = Self.field(field)
    return name == name.uppercased() ? name : name.prefix(1).lowercased() + name.dropFirst()
  }

  /// The secret stood in an open place too, and the Mac took it out there (VK-10).
  static func leftOut(_ places: [String]?, _ kind: VaultKind) -> String? {
    guard let places, !places.isEmpty else { return nil }
    let secret = fields(kind).first(where: \.isSecret).map { lowered($0.name) } ?? "secret"
    let open = places.map { $0 == "title" ? "in the title" : "in the \(lowered($0))" }
    let was = secret.hasSuffix("codes") ? "were" : "was"
    return "The \(secret) \(was) also \(open.formatted(.list(type: .and))). I left it out there."
  }
}
