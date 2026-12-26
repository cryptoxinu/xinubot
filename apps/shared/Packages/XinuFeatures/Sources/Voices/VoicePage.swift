import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// One voice: the owner's own texts that it learnt from, its habits, and the words that describe it.
struct VoicePage: View {
  let voice: Slug
  let workspace: Workspace
  let roster: RosterModel
  let stage: Stage
  let go: (Place) -> Void
  @State private var model: HomeFileModel
  @State private var samples: [VoiceSample] = []
  @State private var audiences: Audiences?

  init(
    _ voice: Slug, workspace: Workspace, roster: RosterModel, stage: Stage,
    go: @escaping (Place) -> Void
  ) {
    self.voice = voice
    self.workspace = workspace
    self.roster = roster
    self.stage = stage
    self.go = go
    _model = State(
      initialValue: HomeFileModel(HomePath.card(voice), workspace: workspace, stage: stage))
  }

  /// It takes no part in messages to other people, so no text of the owner's teaches it.
  private var isForOthers: Bool { audiences?.space(of: voice) != nil }

  var body: some View {
    SidePage("A voice", id: "voice") {
      VStack(alignment: .leading, spacing: Space.xl) {
        FileRead(model: model, workspace: workspace) {
          HeroWords(title: Text(verbatim: name), line: hearers.map { Text(verbatim: $0) })
            .frame(maxWidth: .infinity)
          if isForOthers { texts }
          VoiceHabitsForm(model: model)
          VStack(alignment: .leading, spacing: Space.s) {
            heading("In your words")
            FileText(model: model, prompt: "How it sounds, and what it never does")
          }
          HistoryLink(path: HomePath.voice(voice), go: go)
        }
      }
      .padding(.horizontal, Space.page).padding(.top, Space.l)
    } buttons: {
      FileSave(model: model, workspace: workspace)
    }
    .rereads(workspace, stage, on: workspace.news.rules) { await read() }
  }

  private func heading(_ words: LocalizedStringKey) -> some View {
    Text(words).font(Letters.second.semibold).foregroundStyle(Tint.ink)
      .accessibilityAddTraits(.isHeader)
  }

  private var name: String {
    if case .string(let name)? = model.value("name") { name } else { Words.space(voice) }
  }

  /// "For friends and family, in Personal"
  private var hearers: String? {
    guard let audiences, let space = audiences.space(of: voice) else {
      return "This is how your bots talk with you."
    }
    let names = audiences.audiences(of: voice).map { AudienceWords.name($0).lowercased() }
    let whom = names.isEmpty ? "everybody else" : names.formatted(.list(type: .and))
    return "For \(whom), in \(Words.space(space))"
  }

  private func read() async {
    await model.read()
    if let file = try? await workspace.homeFile(HomePath.voices) {
      samples = VoicesModel.samples(of: voice, (file.files ?? []).map(\.path))
    }
    if let file = try? await workspace.homeFile(HomePath.audiences),
      case .object(let values)? = file.data
    {
      audiences = Audiences(values)
    }
    await roster.suggestions.load()
  }

  // MARK: The owner's texts

  private var offered: ProposalRecord? {
    roster.suggestions.all.first {
      $0.kind == .exemplar && $0.target.contains("\(HomePath.voice(voice))/")
    }
  }

  @ViewBuilder private var texts: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      heading("What it learnt from")
      Text(verbatim: VoiceNeeds.words(samples.count)).font(Letters.second)
        .foregroundStyle(Tint.text2).accessibilityIdentifier("voice.needs")
      if offered != nil, samples.count < VoiceNeeds.full {
        QuietAction(to: Text("Texts of yours wait for your yes"), id: "voice.offered") {
          go(.suggestions)
        }
      }
      ForEach(samples) { sample in
        QuietAction(to: Text(verbatim: sample.title), id: "voice.sample") {
          go(.file(sample.path))
        }
      }
      SampleEntry(
        voice: voice, audiences: audiences?.audiences(of: voice) ?? [], workspace: workspace,
        stage: stage
      ) { await read() }
    }
  }
}

/// A text of the owner's own, typed or pasted. A voice learns from nobody else, so it asks first.
struct SampleEntry: View {
  let voice: Slug
  let audiences: [Slug]
  let workspace: Workspace
  let stage: Stage
  let done: () async -> Void
  @State private var text = ""
  @State private var kind = VoiceSample.Kind.mail
  @State private var audience: Slug?
  @State private var isOpen = false
  @State private var isAsking = false
  @State private var isBusy = false
  @FocusState private var isTyping: Bool

  var body: some View {
    if isOpen {
      VStack(alignment: .leading, spacing: Space.m) {
        TextField("A message you sent", text: $text, axis: .vertical).lineLimit(Self.lines...)
          .entryLook().focused($isTyping).disabled(isAsking)
          .accessibilityIdentifier("sample.text")
        Sentence {
          Text("This is")
          InlinePill(kind.words, id: "sample.kind") {
            ForEach(VoiceSample.Kind.allCases.filter { $0 != kind }) { other in
              Button(other.words) { kind = other }
            }
          }
          if audiences.count > 1 {
            Text("to")
            InlinePill(whom.map { AudienceWords.one($0) } ?? "somebody", id: "sample.audience") {
              ForEach(audiences.filter { $0 != whom }, id: \.self) { other in
                Button(AudienceWords.one(other)) { audience = other }
              }
            }
          }
        }
        .font(Letters.second).foregroundStyle(Tint.ink)
        if isAsking {
          Text("Did you write this?").font(Letters.message.medium).foregroundStyle(Tint.ink)
            .accessibilityAddTraits(.isHeader)
          Text(
            "A voice learns only from you. The text of somebody else would make it sound like them."
          )
          .font(Letters.small).foregroundStyle(Tint.text2)
          Acts {
            WordButton("No", id: "sample.no") { close() }
          } main: {
            Pill("Yes, I wrote it", id: "sample.yes") { save() }
              .disabled(isBusy || !workspace.link.isLive)
          }
        } else {
          Acts {
            WordButton("Not now", id: "sample.close") { close() }
          } main: {
            Pill("Add it", id: "sample.add") {
              isTyping = false
              isAsking = true
            }
            .disabled(!isEnough)
          }
        }
      }
      .padding(Space.l).ground(.card)
    } else {
      QuietAction(.add, id: "sample.open") {
        isOpen = true
        isTyping = true
      }
      .accessibilityLabel("Add a text of yours").disabled(!workspace.link.isLive)
    }
  }

  private static let lines = 3

  private var whom: Slug? { audience ?? audiences.first }

  private var isEnough: Bool {
    text.split(whereSeparator: \.isWhitespace).count >= VoiceSample.leastWords
  }

  private func close() { (text, isOpen, isAsking) = ("", false, false) }

  private func save() {
    isBusy = true
    Task {
      let day = VoiceSample.day(workspace.now())
      let name = "own-\(day)-\(UUID().uuidString.prefix(8).lowercased())"
      do {
        _ = try await workspace.save(
          "\(HomePath.exemplars(voice))/\(kind.rawValue)/\(name).md",
          VoiceSample.file(text, kind, to: whom, on: day), over: "")
        close()
        await done()
      } catch { stage.problem = Words.problem(error) }
      isBusy = false
    }
  }
}

/// The habits of a voice, each with a field of its own.
struct VoiceHabitsForm: View {
  let model: HomeFileModel

  var body: some View {
    VStack(alignment: .leading, spacing: Space.l) {
      Text("How it writes").font(Letters.second.semibold).foregroundStyle(Tint.ink)
        .accessibilityAddTraits(.isHeader)
      line("Its tone is") {
        choice(["register"], VoiceHabits.registers, id: "habit.register")
      }
      line("Short forms such as “don’t”:") {
        choice(["features", "contractions"], VoiceHabits.often, id: "habit.contractions")
      }
      line("Emoji:") { choice(["features", "emoji"], VoiceHabits.emoji, id: "habit.emoji") }
      line("A full stop at the very end:") {
        choice(["features", "end_stop"], VoiceHabits.often, id: "habit.end_stop")
      }
      line("Capital letters:") {
        choice(["features", "capitals"], VoiceHabits.capitals, id: "habit.capitals")
      }
      Facts {
        lengths
        exclamations
        toggle("Semicolons", "semicolons")
        toggle("Dashes", "dashes")
        toggle("Three dots", "ellipses")
        toggle("Lists", "lists")
      }
      LinesField(
        title: "It begins with one of these", prompt: "Hi {first},", id: "habit.greeting",
        lines: lines(["features", "greeting"]))
      LinesField(
        title: "It ends with one of these", prompt: "Best,", id: "habit.sign_off",
        lines: lines(["features", "sign_off"]))
      LinesField(
        title: "It never says", prompt: "One word or phrase on each line", id: "habit.banned",
        lines: lines(["banned"]))
    }
    .font(Letters.second).foregroundStyle(Tint.ink)
  }

  private func line<Choice: View>(
    _ words: LocalizedStringKey, @ViewBuilder _ choice: () -> Choice
  ) -> some View {
    Sentence {
      Text(words)
      choice()
    }
  }

  private func value(_ name: [String]) -> JSONValue? {
    name.count == 1 ? model.value(name[0]) : model.value(name[0], name[1])
  }

  private func choice(_ name: [String], _ all: [String], id: String) -> some View {
    let now: String? = if case .string(let now)? = value(name) { now } else { nil }
    return InlinePill(now.map(VoiceHabits.words) ?? "choose", id: id) {
      ForEach(all.filter { $0 != now }, id: \.self) { other in
        Button(VoiceHabits.words(other)) { model.set(name, to: .string(other)) }
      }
    }
  }

  // MARK: Numbers

  private func numbers(_ value: JSONValue?) -> [Int] {
    guard case .array(let all)? = value else { return [] }
    return all.compactMap { if case .integer(let number) = $0 { Int(number) } else { nil } }
  }

  @ViewBuilder private var lengths: some View {
    let name = ["features", "sentence_words"]
    let now = numbers(value(name))
    if now.count == 2 {
      let set = { (least: Int, most: Int) in
        model.set(name, to: .array([.integer(Int64(least)), .integer(Int64(most))]))
      }
      Stepper(
        "At least \(now[0]) words in a sentence",
        value: Binding {
          now[0]
        } set: {
          set($0, now[1])
        }, in: 1...max(1, now[1] - 1)
      )
      .padding(.vertical, Space.s).accessibilityIdentifier("habit.least")
      Stepper(
        "At most \(now[1]) words in a sentence",
        value: Binding {
          now[1]
        } set: {
          set(now[0], $0)
        }, in: (now[0] + 1)...Self.mostWords
      )
      .padding(.vertical, Space.s).accessibilityIdentifier("habit.most")
    }
  }

  @ViewBuilder private var exclamations: some View {
    let name = ["features", "exclamations"]
    if case .integer(let now)? = value(name) {
      Stepper(
        now == 0 ? "No exclamation marks" : "Exclamation marks in a message: up to \(now)",
        value: Binding {
          Int(now)
        } set: {
          model.set(name, to: .integer(Int64($0)))
        },
        in: 0...Self.mostMarks
      )
      .padding(.vertical, Space.s).accessibilityIdentifier("habit.exclamations")
    }
  }

  /// The daemon takes no number above it.
  private static let mostWords = 100
  private static let mostMarks = 10

  private func toggle(_ title: LocalizedStringKey, _ name: String) -> some View {
    let now = model.value("features", name)
    return Toggle(
      title,
      isOn: Binding {
        now == .bool(true) || now == .string("yes")
      } set: {
        model.set(["features", name], to: .string($0 ? "yes" : "no"))
      }
    )
    .padding(.vertical, Space.s).accessibilityIdentifier("habit.\(name)")
  }

  private func lines(_ name: [String]) -> Binding<[String]> {
    Binding {
      guard case .array(let all)? = value(name) else { return [] }
      return all.compactMap { if case .string(let text) = $0 { text } else { nil } }
    } set: {
      model.set(name, to: .array($0.map(JSONValue.string)))
    }
  }
}

/// A list of short texts, one on each line.
struct LinesField: View {
  let title: LocalizedStringKey
  let prompt: LocalizedStringKey
  let id: String
  @Binding var lines: [String]
  /// What stands in the field while the owner writes: an empty line is no entry yet.
  @State private var text: String?

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text(title)
      TextField(
        prompt,
        text: Binding {
          text ?? lines.joined(separator: "\n")
        } set: { new in
          text = new
          let all = Self.split(new)
          if all != lines { lines = all }
        }, axis: .vertical
      )
      .entryLook().accessibilityLabel(Text(title)).accessibilityIdentifier(id)
    }
    // Another version of the file came in.
    .onChange(of: lines) { if text.map(Self.split) != lines { text = nil } }
  }

  static func split(_ text: String) -> [String] {
    text.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }
      .filter { !$0.isEmpty }
  }
}
