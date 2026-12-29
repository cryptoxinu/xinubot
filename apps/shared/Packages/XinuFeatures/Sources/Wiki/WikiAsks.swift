import Look
import SwiftUI
import UniformTypeIdentifiers
import XinuCards
import XinuProtocol

/// What the owner is asked for with one field.
enum WikiAsk: Identifiable, Equatable {
  case start
  /// A web page or a file, for this page or for none yet.
  case add(WikiPageId?)
  case correct(WikiLine)
  case alias, domain
  case rename(String)

  var id: String {
    switch self {
    case .start: "start"
    case .add: "add"
    case .correct(let line): line.id
    case .alias: "alias"
    case .domain: "domain"
    case .rename: "rename"
    }
  }

  var question: LocalizedStringKey {
    switch self {
    case .start: "Whom or what is it about?"
    case .add: "What should they read?"
    case .correct: "What is right?"
    case .alias: "What else is it called?"
    case .domain: "Which other mail address is theirs?"
    case .rename: "What is it called?"
    }
  }

  var hint: LocalizedStringKey {
    switch self {
    case .start: "Name of a person, a company or a project"
    case .add: "Address of a web page"
    case .correct: "What is right?"
    case .alias, .rename: "Name"
    case .domain: "firm.example"
    }
  }

  var note: LocalizedStringKey? {
    switch self {
    case .start: "Your bots collect here what they find of it from now on."
    case .add: "Only what you add is read. A file has to be plain text or Markdown."
    case .correct: "This line is yours from then on. No bot writes over it."
    case .alias: "What comes under this name goes on the page too."
    case .domain: "The part after the @. Mail from there goes on the page too."
    case .rename: nil
    }
  }

  var yes: LocalizedStringKey {
    switch self {
    case .start: "Start the page"
    case .add: "Add it"
    case .correct, .alias, .domain, .rename: "Save"
    }
  }

  var before: String {
    switch self {
    case .correct(let line): line.text
    case .rename(let title): title
    default: ""
    }
  }

  var isAddress: Bool {
    switch self {
    case .add, .domain: true
    default: false
    }
  }
}

extension View {
  /// The one sheet of the wiki. `save` hears every answer but that to `add`.
  func wikiAsks(
    _ asking: Binding<WikiAsk?>, adding: WikiAdding,
    save: @escaping (WikiAsk, String) async throws -> Void,
    bringBack: @escaping (TombstoneId) async throws -> Void = { _ in },
    done: @escaping () async -> Void
  ) -> some View {
    sheet(item: asking) { ask in
      WikiAskSheet(ask: ask) { words in
        guard case .add(let page) = ask else {
          try await save(ask, words)
          return nil
        }
        let state = try await adding.at(page).address(words).state
        await done()
        return WikiWords.note(state, onPage: page != nil)
      } file: { url in
        guard case .add(let page) = ask else { return nil }
        let state = try await adding.at(page).file(url).state
        await done()
        return WikiWords.note(state, onPage: page != nil)
      } bringBack: {
        try await bringBack($0)
      }
      .sheetLook()
    }
  }
}

extension WikiAdding {
  fileprivate func at(_ page: WikiPageId?) -> Self {
    var other = self
    other.page = page
    return other
  }
}

/// One field, and what came of it when that is not seen on the page at once.
struct WikiAskSheet: View {
  let ask: WikiAsk
  /// Nil: it is done and stands on the page.
  let save: (String) async throws -> String?
  let file: (URL) async throws -> String?
  let bringBack: (TombstoneId) async throws -> Void
  @State private var words: String
  @State private var isBusy = false
  @State private var problem: String?
  @State private var undo: TombstoneId?
  @State private var note: String?
  @State private var picks = false
  @FocusState private var isTyping: Bool
  @Environment(\.dismiss) private var dismiss

  init(
    ask: WikiAsk, save: @escaping (String) async throws -> String?,
    file: @escaping (URL) async throws -> String?,
    bringBack: @escaping (TombstoneId) async throws -> Void
  ) {
    (self.ask, self.save, self.file, self.bringBack) = (ask, save, file, bringBack)
    _words = State(initialValue: ask.before)
  }

  var body: some View {
    AskSheet(alignment: .leading) {
      WikiAskWords(
        ask: ask, words: $words, isTyping: $isTyping, problem: problem, note: note)
    } buttons: {
      if note != nil {
        Pill("Done", size: .large, id: "wiki.ask.done") { dismiss() }
      } else {
        if let undo {
          Pill("Bring that page back", size: .large, id: "wiki.ask.back") {
            run {
              try await bringBack(undo)
              return nil
            }
          }
          .disabled(isBusy)
        } else {
          Pill(ask.yes, size: .large, id: "wiki.ask.save") { run { try await save(said) } }
            .disabled(isBusy || said.isEmpty || said == ask.before)
        }
        if case .add = ask {
          WordButton("Choose a file instead", id: "wiki.ask.file") { picks = true }
            .disabled(isBusy)
        }
        WordButton("Cancel", id: "wiki.ask.close") { dismiss() }
      }
    }
    .fileImporter(isPresented: $picks, allowedContentTypes: Self.texts) { picked in
      guard case .success(let url) = picked else { return }
      run { try await file(url) }
    }
    .onAppear { isTyping = true }
    .onChange(of: words) { (problem, undo) = (nil, nil) }
    .accessibilityElement(children: .contain).accessibilityIdentifier("wiki.ask")
  }

  private static let texts: [UTType] =
    [.plainText] + ["md", "markdown"].compactMap { UTType(filenameExtension: $0) }

  private var said: String { words.trimmingCharacters(in: .whitespacesAndNewlines) }

  private func run(_ work: @escaping () async throws -> String?) {
    guard !isBusy else { return }
    isBusy = true
    Task {
      do {
        note = try await work()
        if note == nil { dismiss() }
      } catch is CancellationError {} catch {
        (problem, undo) = (WikiWords.problem(error), WikiWords.undo(error))
      }
      isBusy = false
    }
  }
}

struct WikiAskWords: View {
  let ask: WikiAsk
  @Binding var words: String
  let isTyping: FocusState<Bool>.Binding
  let problem: String?
  let note: String?

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text(ask.question).font(Letters.heading).accessibilityAddTraits(.isHeader)
      if let note {
        Text(verbatim: note).font(Letters.message).foregroundStyle(Tint.text2)
          .accessibilityIdentifier("wiki.ask.note")
      } else {
        field.accessibilityLabel(Text(ask.question)).accessibilityIdentifier("wiki.ask.text")
        if let more = ask.note {
          Text(more).font(Letters.small).foregroundStyle(Tint.text2)
        }
        if let problem {
          Text(verbatim: problem).exactly().font(Letters.second).foregroundStyle(Tint.danger)
            .accessibilityIdentifier("wiki.ask.problem")
        }
      }
    }
    .foregroundStyle(Tint.ink).fixedSize(horizontal: false, vertical: true)
  }

  @ViewBuilder private var field: some View {
    if ask.isAddress {
      TextField(ask.hint, text: $words).plainEntry().entryLook().focused(isTyping)
    } else {
      TextField(ask.hint, text: $words, axis: .vertical).font(Letters.message).entryLook()
        .lineLimit(1...Size.fieldLines).focused(isTyping)
    }
  }
}
