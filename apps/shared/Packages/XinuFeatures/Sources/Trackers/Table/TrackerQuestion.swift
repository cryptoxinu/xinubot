import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// The one question of a change: what the value is to be. How it is asked follows the type of the field.
struct TrackerQuestion: View {
  let asked: TrackerRowPage.Asked
  let model: TrackerModel
  let copy: TrackerCopy
  let cancel: () -> Void
  let done: (TrackerModel.Saved) -> Void
  /// What stands in the entry, or the option or the person that is picked.
  @State private var text: String
  @State private var date: Date
  @State private var zone: String
  @FocusState private var typing: Bool
  @Environment(\.locale) private var locale

  init(
    asked: TrackerRowPage.Asked, model: TrackerModel, copy: TrackerCopy,
    cancel: @escaping () -> Void, done: @escaping (TrackerModel.Saved) -> Void
  ) {
    (self.asked, self.model, self.copy) = (asked, model, copy)
    (self.cancel, self.done) = (cancel, done)
    let was = asked.row.data[asked.field.name]
    let time = PlaceTime(was)
    var day: Date?
    if case .string(let text)? = was { day = PlaceTime.date("\(text)T00:00") }
    _text = State(initialValue: TrackerEntry.text(was, asked.field))
    _date = State(initialValue: time.flatMap { PlaceTime.date($0.shown) } ?? day ?? Self.today)
    _zone = State(initialValue: time?.zone.identifier ?? TimeZone.current.identifier)
  }

  /// Now on the clock of this device, read as if it were that of Greenwich, as the entry shows every time.
  private static var today: Date {
    let now = Date.now
    return now.addingTimeInterval(TimeInterval(TimeZone.current.secondsFromGMT(for: now)))
  }

  var body: some View {
    let read = self.read
    let why = model.whyNot(asked.field)
    VStack(alignment: .leading, spacing: Space.l) {
      Text(verbatim: TrackerWords.field(asked.field.name)).font(Letters.lead)
        .foregroundStyle(Tint.ink).accessibilityAddTraits(.isHeader)
      entry
      if case .problem(let words) = read {
        note(words, Tint.text2).accessibilityIdentifier("tracker.entry.problem")
      }
      if let refusal = model.refusal {
        note(refusal, Tint.danger).accessibilityIdentifier("tracker.refusal")
      }
      if let why { note(why, Tint.text2).accessibilityIdentifier("tracker.why_not") }
      Acts {
        if was != nil, !copy.head.key.contains(asked.field.name) {
          WordButton("Leave it empty", id: "tracker.clear") { save(.null) }
            .disabled(why != nil || model.isSaving)
        }
      } words: {
        WordButton("Cancel", id: "tracker.cancel", action: cancel)
      } main: {
        Pill("Save the change", id: "tracker.save") {
          if case .value(let value) = read { save(value) }
        }
        .disabled(why != nil || model.isSaving || !isChange(read))
      }
    }
    .onAppear { typing = true }
    .accessibilityElement(children: .contain).accessibilityIdentifier("tracker.question")
  }

  private var was: JSONValue? {
    asked.row.data[asked.field.name].flatMap { $0 == .null ? nil : $0 }
  }

  private var read: TrackerEntry.Read {
    switch asked.field.type {
    case .select, .person: .value(text.isEmpty ? .null : .string(text))
    case .date: .value(.string(String(PlaceTime.words(date).prefix(10))))
    case .datetime:
      .value(
        .object(["local": .string(PlaceTime.words(date)), "timeZone": .string(zone)]))
    default: TrackerEntry.read(text, asked.field, was: was, locale: locale)
    }
  }

  private func isChange(_ read: TrackerEntry.Read) -> Bool {
    guard case .value(let value) = read else { return false }
    return (value == .null ? nil : value) != was
  }

  private func save(_ value: JSONValue) {
    Task { done(await model.save(value, in: asked.field, of: asked.row)) }
  }

  private func note(_ words: String, _ tint: Color) -> some View {
    Text(verbatim: words).font(Letters.second).foregroundStyle(tint)
      .fixedSize(horizontal: false, vertical: true)
  }

  // MARK: The entries

  @ViewBuilder private var entry: some View {
    let name = TrackerWords.field(asked.field.name)
    switch asked.field.type {
    case .select:
      answers(
        (asked.field.options ?? []).map {
          (id: $0, name: TrackerWords.value(.string($0), asked.field) ?? $0)
        })
    case .person:
      answers(
        copy.people.map { (id: $0.key, name: TrackerWords.seen($0.value)) }.sorted {
          $0.name.localizedStandardCompare($1.name) == .orderedAscending
        })
    case .date:
      picker(name, .date)
    case .datetime:
      picker(name, [.date, .hourAndMinute])
      zones
    default:
      TextField(name, text: $text, axis: .vertical)
        .focused($typing).font(Letters.message).entryLook()
        .autocorrectionDisabled(asked.field.type != .text)
        .accessibilityIdentifier("tracker.entry")
    }
  }

  private func answers(_ all: [(id: String, name: String)]) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      ForEach(all, id: \.id) { answer in
        AnswerRow(
          Text(MarkedText.attributed(answer.name)), isPicked: text == answer.id,
          id: "tracker.answer.\(answer.id)"
        ) { text = answer.id }
      }
    }
  }

  /// It works on the clock of the place, so this device must not move the time to its own zone.
  private func picker(_ name: String, _ parts: DatePickerComponents) -> some View {
    DatePicker(selection: $date, displayedComponents: parts) {
      Text(parts == .date ? "Day" : "Day and time")
    }
    .environment(\.timeZone, .gmt).environment(\.calendar, Self.calendar)
    .font(Letters.message).frame(minHeight: Size.touch)
    .accessibilityLabel(Text(verbatim: name)).accessibilityIdentifier("tracker.entry")
  }

  private static let calendar: Calendar = {
    var calendar = Calendar.current
    calendar.timeZone = .gmt
    return calendar
  }()

  private var zones: some View {
    Sentence {
      Text("On the clock of")
      InlinePill(PlaceTime.town(of: zone), id: "tracker.zone") {
        ForEach(nearZones, id: \.self) { name in
          Button(PlaceTime.town(of: name)) { zone = name }
        }
        Menu("Another place") {
          ForEach(Self.regions, id: \.name) { region in
            Menu(region.name) {
              ForEach(region.zones, id: \.self) { name in
                Button(PlaceTime.town(of: name)) { zone = name }
              }
            }
          }
        }
      }
    }
    .font(Letters.message).foregroundStyle(Tint.ink)
  }

  /// Those that this tracker already has, and that of this device.
  private var nearZones: [String] {
    let used = copy.rows.flatMap { row in
      copy.head.fields.compactMap { PlaceTime(row.data[$0.name])?.zone.identifier }
    }
    return Set(used + [zone, TimeZone.current.identifier]).sorted {
      PlaceTime.town(of: $0) < PlaceTime.town(of: $1)
    }
  }

  private static let regions: [(name: String, zones: [String])] = Dictionary(
    grouping: TimeZone.knownTimeZoneIdentifiers.filter { $0.contains("/") }
  ) { String($0.prefix { $0 != "/" }) }
  .map { (name: $0.key, zones: $0.value.sorted()) }.sorted { $0.name < $1.name }
}
