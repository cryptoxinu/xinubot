import Look
import Observation
import SwiftUI
import XinuCards
import XinuProtocol

/// What the owner puts on the sheet of a form and has not handed in yet. It outlives a lock and an end of the app.
@MainActor @Observable
final class ErrandTyping {
  /// By the field, each as the daemon takes it, but for the name of the field.
  private(set) var values: [String: JSONObject] = [:]
  @ObservationIgnored private let store: HalfWritten

  static func of(_ context: CardContext) -> ErrandTyping {
    context.stage.one("errand.\(context.card.id)") { ErrandTyping(context) }
  }

  init(_ context: CardContext) { store = HalfWritten(context) }

  func read() async {
    guard let kept = await store.read() else {
      // Typed while the store was read.
      if !values.isEmpty { keep() }
      return
    }
    let before = kept.compactMapValues { value -> JSONObject? in
      if case .object(let fields) = value { fields } else { nil }
    }
    // What was typed while the store was read counts.
    values = before.merging(values) { $1 }
    keep()
  }

  func text(_ field: String) -> String? {
    if case .string(let text)? = values[field]?["text"] { text } else { nil }
  }
  func option(_ field: String) -> String? {
    guard case .array(let all)? = values[field]?["options"], case .string(let one)? = all.first
    else { return nil }
    return one
  }
  func isOn(_ field: String) -> Bool? {
    if case .bool(let on)? = values[field]?["on"] { on } else { nil }
  }
  func isBlank(_ field: String) -> Bool { values[field]?["blank"] == .bool(true) }

  /// An empty text is no answer. That a field stays empty is said with a word of its own.
  func set(_ field: String, text: String) {
    put(field, text.isEmpty ? nil : ["text": .string(text)])
  }
  func set(_ field: String, option: String) { put(field, ["options": .array([.string(option)])]) }
  func set(_ field: String, on: Bool) { put(field, ["on": .bool(on)]) }
  func leaveBlank(_ field: String) { put(field, ["blank": .bool(true)]) }
  func forget(_ field: String) { put(field, nil) }

  private func put(_ field: String, _ value: JSONObject?) {
    guard values[field] != value else { return }
    values[field] = value
    keep()
  }
  private func keep() { store.keep(values.isEmpty ? nil : values.mapValues(JSONValue.object)) }

  /// What is handed in: only fields that are on the sheet now.
  func answers(on fields: [String]) -> [ErrandValue] {
    fields.compactMap { field in
      guard values[field] != nil else { return nil }
      return ErrandValue(
        field: field, text: text(field), options: option(field).map { [$0] }, on: isOn(field),
        blank: isBlank(field) ? true : nil)
    }
  }
}

/// The sheet of a form while it can still be changed: first what is missing, then every line, then how far it goes. It is
/// handed in as a whole, and the Mac draws the sheet again.
struct ErrandForm: View {
  let errand: ErrandCard
  let context: CardContext
  @State private var typing: ErrandTyping
  @State private var changing: Set<String> = []
  /// On their way to the Mac. They stay in their fields until it has drawn the sheet with them.
  @State private var handedIn: [String: JSONObject] = [:]
  @State private var sends: Bool
  @State private var again: Bool
  @State private var limit: ErrandLimit?

  init(errand: ErrandCard, context: CardContext) {
    (self.errand, self.context) = (errand, context)
    _typing = State(initialValue: ErrandTyping.of(context))
    _sends = State(initialValue: errand.record?.releases.submit ?? false)
    _again = State(initialValue: errand.record?.again?.ticked ?? false)
    _limit = State(initialValue: errand.record?.limit)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: Space.card) {
      if !errand.gaps.isEmpty {
        SheetHeading("What is missing")
        ForEach(errand.gaps, id: \.field) { ErrandGapField(gap: $0, typing: typing) }
      }
      if let record = errand.record {
        lines(record)
        switches(record)
        if let limit { limits(limit, record.limit) }
        Pill("Put this on the sheet", size: .large, id: "errand.save") { save(record) }
          .disabled(!hasChanges(record))
      }
    }
    .task { await typing.read() }
    .onChange(of: errand.record?.rev) { drawnAgain() }
  }

  private func lines(_ record: ErrandRecord) -> some View {
    let open = Set(errand.gaps.map(\.field))
    let lines = record.lines.filter { !open.contains($0.field) }
    let wanted = Dictionary((errand.editors ?? []).map { ($0.field, $0) }) { first, _ in first }
    return VStack(alignment: .leading, spacing: Space.s) {
      if !lines.isEmpty { SheetHeading("What goes in") }
      ForEach(lines, id: \.field) { line in
        ErrandLineRow(line: line)
        if changing.contains(line.field) || typing.values[line.field] != nil {
          ErrandLineField(line: line, gap: wanted[line.field], typing: typing) {
            changing.remove(line.field)
          }
        } else {
          HStack(spacing: Space.l) {
            if line.canBeTyped {
              WordButton("Change", .ink, id: "errand.change.\(line.field)") {
                changing.insert(line.field)
              }
            }
            if case .owner = line.source, wanted[line.field]?.kind != .check {
              WordButton("Keep for next time", id: "errand.keep.\(line.field)") {
                context.perform(
                  ErrandModule.answer(.keepAnswer(ErrandKeepAnswers(fields: [line.field]))))
              }
            }
          }
        }
      }
    }
  }

  @ViewBuilder private func switches(_ record: ErrandRecord) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Toggle("Send the form when it is filled in", isOn: $sends)
        .accessibilityIdentifier("errand.submit")
      if let words = ErrandWords.obligation(record.obligation) {
        NoteLine(symbol: "exclamationmark.triangle", text: Text(verbatim: words))
      }
      if record.again != nil {
        Toggle("Send it again", isOn: $again).accessibilityIdentifier("errand.again")
      }
    }
    .font(Letters.second)
  }

  /// Both can only become less than what the sheet has.
  private func limits(_ limit: ErrandLimit, _ most: ErrandLimit) -> some View {
    let now = context.status.now
    return FactRow(Text("Limit")) {
      VStack(alignment: .leading, spacing: Space.xs) {
        InlinePill("At most \(MandateWords.money(limit.microUsd))", id: "errand.limit.money") {
          ForEach([100_000, 250_000].filter { $0 < most.microUsd } + [most.microUsd], id: \.self) {
            amount in
            Button(MandateWords.money(amount)) { self.limit?.microUsd = amount }
          }
        }
        InlinePill(
          "Until \(Words.moment(Date(millis: limit.until), now: now))", id: "errand.limit.time"
        ) {
          ForEach([1, 6], id: \.self) { hours in
            let end = now.addingTimeInterval(Double(hours) * 3600).millis
            if end < most.until {
              Button(hours == 1 ? "For an hour" : "For \(hours) hours") { self.limit?.until = end }
            }
          }
          Button("Until \(Words.moment(Date(millis: most.until), now: now))") {
            self.limit?.until = most.until
          }
        }
      }
    }
  }

  private func values(_ record: ErrandRecord) -> [ErrandValue] {
    var seen: Set<String> = []
    let fields = (errand.gaps.map(\.field) + record.lines.map(\.field)).filter {
      seen.insert($0).inserted
    }
    return typing.answers(on: fields)
  }

  private func hasChanges(_ record: ErrandRecord) -> Bool {
    !values(record).isEmpty || sends != record.releases.submit
      || (record.again.map { $0.ticked != again } ?? false) || limit != record.limit
  }

  private func save(_ record: ErrandRecord) {
    let edit = ErrandEdit(
      rev: record.rev, values: values(record),
      submit: sends == record.releases.submit ? nil : sends,
      again: record.again.flatMap { $0.ticked == again ? nil : again },
      limit: limit == record.limit ? nil : limit)
    context.perform(ErrandModule.answer(.edit(edit)))
    handedIn = typing.values
  }

  /// What was typed since then is not on the new sheet, so it stays.
  private func drawnAgain() {
    for (field, value) in handedIn where typing.values[field] == value {
      typing.forget(field)
      changing.remove(field)
    }
    handedIn = [:]
    sends = errand.record?.releases.submit ?? false
    again = errand.record?.again?.ticked ?? false
    limit = errand.record?.limit
  }
}

extension ErrandLine {
  /// A file and a box to tick have no words of their own.
  fileprivate var canBeTyped: Bool {
    switch source {
    case .answer, .figure, .owner, .draft, .known, .default, .option, .blank: true
    case .file, .terms, .newPassword, .unknown: false
    }
  }
}

/// Another answer for one line, given as the page takes it, or none at all.
private struct ErrandLineField: View {
  let line: ErrandLine
  /// Nil: the Mac is of a version that does not say how the page wants it.
  let gap: ErrandGap?
  let typing: ErrandTyping
  let close: () -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      if typing.isBlank(line.field) {
        NoteLine(symbol: "circle.dashed", text: Text("This stays empty"))
      } else {
        if let gap {
          ErrandEntry(gap: gap, typing: typing, was: line.shown)
        } else {
          ErrandWordsField("What goes in instead", field: line.field, lines: 1...8, typing: typing)
        }
        if gap?.required != true {
          WordButton("Leave it empty", id: "errand.blank.\(line.field)") {
            typing.leaveBlank(line.field)
          }
        }
      }
      WordButton("Keep it as it is", id: "errand.as_is.\(line.field)") {
        typing.forget(line.field)
        close()
      }
    }
  }
}

/// One thing that the page asks for and nobody has answered yet, in the page's own words.
struct ErrandGapField: View {
  let gap: ErrandGap
  let typing: ErrandTyping

  private var field: String { gap.field }

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text(MarkedText.attributed(gap.label)).exactly().font(Letters.second.semibold)
        .fixedSize(horizontal: false, vertical: true)
      if let help = gap.help, !help.isEmpty { small(help) }
      if let why = gap.why { small(why.prefix(1).uppercased() + why.dropFirst()) }
      if typing.isBlank(field) {
        NoteLine(symbol: "circle.dashed", text: Text("This stays empty"))
        WordButton("Answer it", .ink, id: "errand.answer.\(field)") { typing.forget(field) }
      } else {
        ErrandEntry(gap: gap, typing: typing)
        offers
        if !gap.required {
          WordButton("Leave it empty", id: "errand.blank.\(field)") { typing.leaveBlank(field) }
        }
      }
    }
    .accessibilityElement(children: .contain)
  }

  /// A draft of the bot stands on the sheet under its name. With a tap it is the owner's own, as the answer of last time
  /// is, and both can be changed in the field.
  @ViewBuilder private var offers: some View {
    if typing.values[field] == nil {
      if let draft = gap.draft { offer("Your bot suggests", draft, id: "errand.draft.\(field)") }
      if let last = gap.last { offer("Last time", last, id: "errand.last.\(field)") }
    }
  }

  @ViewBuilder private func offer(_ name: LocalizedStringKey, _ text: String, id: String)
    -> some View
  {
    FieldLine(name, text)
    if gap.takesWords {
      WordButton("Take this", .ink, id: id) { typing.set(field, text: text) }
    }
  }

  private func small(_ text: String) -> some View {
    Text(MarkedText.attributed(text)).exactly().font(Letters.small).foregroundStyle(Tint.text2)
      .fixedSize(horizontal: false, vertical: true)
  }
}

extension ErrandGap {
  fileprivate var takesWords: Bool {
    switch kind {
    case .choice, .multiChoice, .check, .file, .password, .code: false
    default: true
    }
  }
}

/// The place for an answer, by what the page takes there: words, one of its choices, or a box to tick.
private struct ErrandEntry: View {
  let gap: ErrandGap
  let typing: ErrandTyping
  /// What stands on the sheet for it now, in its words.
  var was: String?

  private var field: String { gap.field }

  @ViewBuilder var body: some View {
    switch gap.kind {
    case .choice, .multiChoice:
      let options = gap.options ?? []
      ChoiceList {
        ForEach(Array(options.enumerated()), id: \.offset) { index, option in
          ChoiceRow(
            key: ChoiceRow.key(index), text: Text(MarkedText.attributed(option.text)).exactly(),
            state: picked(option) ? .picked : .open,
            id: "errand.option.\(field).\(index)"
          ) { typing.set(field, option: option.value) }
        }
      }
    case .check:
      Toggle(
        "Tick this box",
        isOn: Binding(
          get: { typing.isOn(field) ?? (was == "Yes") }, set: { typing.set(field, on: $0) })
      )
      .font(Letters.second).accessibilityIdentifier("errand.check.\(field)")
    case .file:
      NoteLine(
        symbol: "paperclip",
        text: Text("Send the file in this talk and say that it goes in here."))
    case .password, .code:
      NoteLine(symbol: "lock", text: Text("This is yours to type on the site."))
    case .text, .longText, .email, .phone, .url, .number, .date, .unknown:
      ErrandWordsField(
        was == nil ? "Your answer" : "What goes in instead", field: field,
        lines: gap.kind == .longText ? 3...12 : 1...4, typing: typing)
      if let most = gap.maxChars, let text = typing.text(field), text.count > most {
        NoteLine(
          symbol: "exclamationmark.triangle",
          text: Text("The page takes \(most) characters. This has \(text.count)."),
          tint: Tint.danger)
      }
    }
  }

  private func picked(_ option: ErrandChoice) -> Bool {
    typing.option(field).map { $0 == option.value } ?? (was == option.text)
  }
}

private struct ErrandWordsField: View {
  let name: LocalizedStringKey
  let field: String
  let lines: ClosedRange<Int>
  let typing: ErrandTyping

  init(_ name: LocalizedStringKey, field: String, lines: ClosedRange<Int>, typing: ErrandTyping) {
    (self.name, self.field, self.lines, self.typing) = (name, field, lines, typing)
  }

  var body: some View {
    TextField(
      name,
      text: Binding(get: { typing.text(field) ?? "" }, set: { typing.set(field, text: $0) }),
      axis: .vertical
    )
    .lineLimit(lines).entryLook().accessibilityIdentifier("errand.text.\(field)")
  }
}
