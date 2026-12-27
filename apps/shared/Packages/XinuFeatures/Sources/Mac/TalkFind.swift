import Look
import Observation
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuStore
import XinuSync

/// Looks for words in the open talk. It reads what this Mac holds and asks nobody.
@MainActor @Observable
final class TalkFind {
  /// One message that has the words.
  struct Hit: Equatable {
    /// As the row of the talk is called.
    let row: String
    /// So many messages from it to the end.
    let back: Int
    /// Each step is a new one, so that the talk goes there again.
    var step = 0
  }

  private(set) var isOpen = false
  /// Each asks for the keyboard.
  private(set) var calls = 0
  var words = ""
  /// The newest first.
  private(set) var hits: [Hit] = []
  private(set) var at = 0
  private(set) var steps = 0
  /// Where the talk stands now.
  private(set) var hit: Hit?
  /// The words that `hits` belongs to.
  private(set) var looked = ""
  /// So many times it gave the keyboard back to the talk.
  private(set) var ends = 0

  func open() {
    isOpen = true
    calls += 1
  }

  func close() {
    guard isOpen || !words.isEmpty else { return }
    (isOpen, words, looked, hits, at, hit) = (false, "", "", [], 0, nil)
  }

  /// The owner is done with it, and goes on writing.
  func giveBack() { ends += 1 }

  /// Further up, and from the first message to the last one again.
  func next() {
    guard !hits.isEmpty else { return }
    at = (at + 1) % hits.count
    go()
  }

  func look(in thread: ThreadId, of workspace: Workspace) async {
    let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !words.isEmpty else {
      (looked, hits, at, hit) = ("", [], 0, nil)
      return
    }
    guard let all = try? await workspace.store.thread(thread, limit: .max).all,
      !Task.isCancelled
    else { return }
    (hits, at, looked) = (Self.hits(of: words, in: all), 0, words)
    if hits.isEmpty { hit = nil } else { go() }
  }

  static func hits(of words: String, in messages: [MessageRecord]) -> [Hit] {
    messages.reversed().enumerated().compactMap { index, message in
      guard MarkedText.words(of: message.blocks).localizedStandardContains(words) else {
        return nil
      }
      return Hit(row: TimelineRow.message(message).id, back: index + 1)
    }
  }

  private func go() {
    steps += 1
    var next = hits[at]
    next.step = steps
    hit = next
  }
}

/// The bar over the talk. Return goes further up, Escape closes it.
struct FindBar: View {
  @Bindable var find: TalkFind
  let thread: ThreadId
  let workspace: Workspace
  /// Gives the keyboard back.
  let done: () -> Void
  @FocusState private var isTyping: Bool

  var body: some View {
    HStack(spacing: Space.s) {
      SideSearch(text: $find.words, isTyping: $isTyping, id: "find.words")
        .onSubmit { find.next() }
      if !find.looked.isEmpty {
        Text(count).font(Letters.small).foregroundStyle(Tint.text2).fixedSize()
          .accessibilityIdentifier("find.count")
      }
      RoundButton("Find next", "chevron.up", id: "find.next") { find.next() }
        .disabled(find.hits.isEmpty)
      RoundButton("Close", "xmark", id: "find.close") { close() }
    }
    .frame(maxWidth: Size.macCard)
    .padding(.horizontal, Space.page)
    .onChange(of: find.calls, initial: true) { isTyping = true }
    .task(id: find.words) {
      // Whoever still types looks for a longer word.
      try? await Task.sleep(for: .milliseconds(150))
      if !Task.isCancelled { await find.look(in: thread, of: workspace) }
    }
    .onEscape { close() }
    .accessibilityElement(children: .contain).accessibilityIdentifier("find")
  }

  private var count: LocalizedStringKey {
    find.hits.isEmpty ? "Not in this talk" : "\(find.at + 1) of \(find.hits.count)"
  }

  private func close() {
    find.close()
    done()
  }
}

extension EnvironmentValues {
  /// Of a talk in a window of its own. In the main window it is the one of the desk.
  @Entry var ownFind: TalkFind?
}

/// Behind the message that was found.
struct FoundMark: View {
  var body: some View { Color.clear.ground(.marked).padding(.horizontal, -Space.s) }
}
