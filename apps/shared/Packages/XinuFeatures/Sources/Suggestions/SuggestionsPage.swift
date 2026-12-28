import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSigning
import XinuSync

/// Everything that holds only once the owner said yes, one card each.
struct SuggestionsPage: View {
  let roster: RosterModel
  let stage: Stage
  let go: (Place) -> Void

  private var model: Suggestions { roster.suggestions }
  private var workspace: Workspace { roster.workspace }

  var body: some View {
    SidePage("Suggestions", id: "suggestions") {
      LazyVStack(spacing: Space.ten) {
        if !model.all.isEmpty {
          ForEach(model.all, id: \.id) { proposal in
            SuggestionCard(proposal: proposal, roster: roster, stage: stage, go: go)
          }
        } else if model.isLoaded {
          Hero(
            .app, state: .done, title: Text("Nothing waits"),
            line: Text(
              "When a bot wants to remember something, or to change how it works, it asks here."))
        } else if let problem = model.problem {
          Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.text2)
        } else {
          ComingRows("Your suggestions are on their way")
        }
      }
      .padding(.horizontal, Space.l).padding(.top, Space.l)
    } buttons: {
    }
    .rereads(workspace, stage, on: workspace.news.rules) { await model.load() }
  }
}

/// What is suggested, where it comes from, and the answer.
struct SuggestionCard: View {
  let proposal: ProposalRecord
  let roster: RosterModel
  let stage: Stage
  let go: (Place) -> Void

  private var workspace: Workspace { roster.workspace }

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      if proposal.isCompanyFigure {
        SuggestionSource(proposal: proposal, roster: roster, go: go)
        MetricProposalView(focus: .suggestion(proposal), stage: stage)
      } else {
        Text(MarkedText.attributed(SuggestionWords.question(proposal) { name($0) }))
          .font(Letters.lead).foregroundStyle(Tint.ink).accessibilityAddTraits(.isHeader)
        if let task = roster.task(of: proposal) {
          ProposedTaskNote(task: task, diff: proposal.diff)
        } else {
          SuggestionBody(proposal: proposal, workspace: workspace) { name($0) }
        }
        if let reason = SuggestionWords.reason(proposal) {
          Text(MarkedText.attributed(reason)).font(Letters.second).foregroundStyle(Tint.text2)
        }
        SuggestionSource(proposal: proposal, roster: roster, go: go)
        SuggestionActs(proposal: proposal, roster: roster, stage: stage, go: go)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(Space.l).ground(.card)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("suggestion.\(proposal.id)")
  }

  private func name(_ bot: Slug) -> String { roster.name(of: bot) }
}

/// Read before the answer in both Suggestions and Needs you.
struct SuggestionSource: View {
  let proposal: ProposalRecord
  let roster: RosterModel
  let go: (Place) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      let talk = SuggestionWords.thread(proposal).flatMap { roster.threads[$0]?.thread.title }
      if let words = SuggestionWords.tainted(proposal, talk: talk) {
        NoteLine(symbol: "exclamationmark.triangle", text: Text(MarkedText.attributed(words)))
      }
      let origin = SuggestionWords.origin(proposal, now: roster.workspace.now()) {
        roster.name(of: $0)
      }
      if let thread = SuggestionWords.thread(proposal), roster.threads[thread] != nil {
        QuietAction(to: Text(verbatim: origin), id: "suggestion.talk") { go(.thread(thread)) }
      } else {
        Text(verbatim: origin).font(Letters.small).foregroundStyle(Tint.text2)
      }
    }
  }
}

extension RosterModel {
  /// What a proposed way of doing something means. The daemon says it on the card, and the record has only the files.
  func task(of proposal: ProposalRecord) -> ProposedTask? {
    needs.lazy.compactMap { card in
      if let shown = Suggestions.shown(card), shown.proposalId == proposal.id,
        shown.diff == proposal.diff
      {
        shown.task
      } else {
        nil
      }
    }.first
  }
}

/// The thing itself: a sentence, a list, or the lines that come and go.
private struct SuggestionBody: View {
  let proposal: ProposalRecord
  let workspace: Workspace
  let name: (Slug) -> String
  @State private var whole: String?
  @State private var problem: String?

  var body: some View {
    switch proposal.kind {
    case .fact:
      VStack(alignment: .leading, spacing: Space.hair) {
        Text(MarkedText.attributed(proposal.diff.trimmingCharacters(in: .newlines))).exactly()
          .font(Letters.message.medium).foregroundStyle(Tint.ink)
        if let about = SuggestionWords.about(proposal) {
          Text(MarkedText.attributed(about)).font(Letters.second).foregroundStyle(Tint.text2)
        }
      }
    case .audience:
      Text(MarkedText.attributed(proposal.diff.trimmingCharacters(in: .newlines))).exactly()
        .font(Letters.message).foregroundStyle(Tint.ink)
    // Their texts stand beside the ticks.
    case .exemplar: EmptyView()
    default:
      VStack(alignment: .leading, spacing: Space.s) {
        let text = whole ?? proposal.diff
        // A change of files comes with their names and the numbers of its lines, which are for programs.
        if HomeWords.files(text).isEmpty {
          WholeChange(text: text)
        } else {
          FilesDiff(diff: text, path: "", bot: name)
        }
        if let sha = proposal.diffBlob, whole == nil {
          QuietAction(to: Text("The whole change"), id: "suggestion.whole") {
            Task { await read(sha) }
          }
        }
        if let problem {
          Text(verbatim: problem).font(Letters.small).foregroundStyle(Tint.danger)
        }
      }
    }
  }

  private func read(_ sha: Sha256) async {
    do {
      whole = String(decoding: try await workspace.blob(sha), as: UTF8.self)
      problem = nil
    } catch is CancellationError {} catch { problem = Words.problem(error) }
  }
}

/// The answer to one suggestion, in the list and in "Needs you".
struct SuggestionActs: View {
  let proposal: ProposalRecord
  let roster: RosterModel
  let stage: Stage
  let go: (Place) -> Void
  @State private var home: SuggestionWords.Home?
  @State private var choice: String?
  @State private var left: Set<String> = []
  @State private var newWords: String?
  @State private var isLooking = false
  @FocusState private var isTyping: Bool

  private var model: Suggestions { roster.suggestions }
  private var isLive: Bool { roster.workspace.link.isLive }

  var body: some View {
    if let decided = model.decided[proposal.id] {
      let words = SuggestionWords.decided(decided.answer, task: roster.task(of: proposal))
      FootLine(Text(verbatim: words)) {
        FootButton("Undo", id: "suggestion.undo") { model.takeBack(proposal.id) }
      }
    } else {
      VStack(alignment: .leading, spacing: Space.m) {
        if let known = model.known[proposal.id] {
          NoteLine(
            symbol: "arrow.triangle.swap",
            text: Text(MarkedText.attributed("Now believed: \(known)")))
          Text("Replace it?").font(Letters.message.medium).foregroundStyle(Tint.ink)
        }
        details
        acts
        if roster.workspace.link.isOutOfReach {
          Text("Your Mac cannot be reached, so this waits.").font(Letters.small)
            .foregroundStyle(Tint.text2)
        }
      }
    }
  }

  // MARK: What the owner can change in it

  @ViewBuilder private var details: some View {
    let homes = SuggestionWords.homes(proposal) { roster.name(of: $0) }
    if homes.count > 1 {
      Sentence {
        Text("Known to")
        InlinePill((home ?? homes[0]).words, id: "suggestion.home") {
          ForEach(homes.filter { $0 != home ?? homes[0] }) { other in
            Button(other.words) { home = other }
          }
        }
      }
      .font(Letters.second).foregroundStyle(Tint.ink)
    }
    let choices = SuggestionWords.choices(proposal)
    if !choices.isEmpty {
      Sentence {
        Text("This is")
        InlinePill(picked.map(Words.space) ?? "choose", id: "suggestion.choice") {
          ForEach(choices.filter { $0 != picked }, id: \.self) { other in
            Button(Words.space(other)) { choice = other }
          }
        }
      }
      .font(Letters.second).foregroundStyle(Tint.ink)
    }
    ForEach(SuggestionWords.samples(proposal)) { sample in
      AnswerRow(
        Text(MarkedText.attributed(sample.text)), line: Text(verbatim: sample.day),
        isPicked: !left.contains(sample.id), id: "suggestion.sample.\(sample.id)"
      ) {
        if left.remove(sample.id) == nil { left.insert(sample.id) }
      }
    }
    if newWords != nil {
      TextField(
        "In your words",
        text: Binding {
          newWords ?? ""
        } set: {
          newWords = $0
        }, axis: .vertical
      )
      .entryLook().focused($isTyping).lineLimit(1...Size.fieldLines)
      .accessibilityIdentifier("suggestion.words")
    }
  }

  private var picked: String? { choice ?? SuggestionWords.guess(proposal) }

  private var canEdit: Bool {
    proposal.kind == .fact && SuggestionWords.about(proposal) != nil && newWords == nil
  }

  // MARK: The acts

  private var acts: some View {
    let answers = roster.task(of: proposal).map(ProposedTaskWords.answers)
    let yes: LocalizedStringResource =
      proposal.kind == .rule || model.isSigned(proposal)
      ? "Look at it" : answers?.yes ?? (model.known[proposal.id] == nil ? "Keep" : "Replace")
    return Acts {
      if canEdit {
        WordButton("Change the words", id: "suggestion.edit") {
          newWords = proposal.diff.trimmingCharacters(in: .newlines)
          isTyping = true
        }
      }
    } words: {
      WordButton(id: "suggestion.decline") {
        model.decide(proposal, ProposalAnswer(keeps: false), on: stage)
      } words: {
        Text(exactly: answers?.no ?? "Decline")
      }
      .disabled(!isLive)
    } main: {
      Pill(id: "suggestion.keep", action: keep) { PillWords(title: Text(exactly: yes)) }
        .disabled(!isLive || isLooking || !canKeep)
    }
  }

  private var canKeep: Bool {
    switch proposal.kind {
    case .audience: picked != nil
    case .exemplar: left.count < SuggestionWords.samples(proposal).count
    default: newWords.map { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty } ?? true
    }
  }

  private var answer: ProposalAnswer {
    var answer = ProposalAnswer(keeps: true)
    answer.replaces = model.known[proposal.id] != nil
    answer.scope = home?.scope
    answer.drop = left.sorted()
    let words = newWords?.trimmingCharacters(in: .whitespacesAndNewlines)
    answer.text = proposal.kind == .audience ? picked : words
    return answer
  }

  private func keep() {
    if proposal.kind == .rule { return go(.waiting) }
    if model.isSigned(proposal) {
      let body = OwnerProposal(
        expiresAt: 0, epoch: 0, deviceId: "", nonce: "", proposalId: proposal.id,
        diffDigest: sha256Hex(proposal.diff), confirmReplace: false)
      Task { await stage.perform(.sign(.owner(.proposal(body))), card: nil) }
      return
    }
    guard model.needsLook(proposal) else { return model.decide(proposal, answer, on: stage) }
    isLooking = true
    Task {
      await model.look(at: proposal, answer, on: stage)
      isLooking = false
    }
  }
}
