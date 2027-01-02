import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync

/// One person: their addresses and their voice. Here the owner says that two are one, or that one is two.
struct PersonPage: View {
  let workspace: Workspace
  let stage: Stage
  let go: (Place) -> Void
  @State private var model: PersonModel
  @State private var others: PeopleModel
  @State private var voices: VoicesModel
  @FocusState private var isTyping: Bool
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  init(
    _ id: EntityId, in space: Slug, workspace: Workspace, stage: Stage,
    go: @escaping (Place) -> Void
  ) {
    self.workspace = workspace
    self.stage = stage
    self.go = go
    _model = State(initialValue: PersonModel(id, in: space, workspace))
    _others = State(initialValue: PeopleModel(workspace, space: space, into: id))
    _voices = State(initialValue: VoicesModel(workspace))
  }

  var body: some View {
    SidePage("Person", id: "person") {
      VStack(alignment: .leading, spacing: Space.l) {
        // The list of the others says it by itself.
        if !workspace.link.isLive, model.step != .picking {
          OfflinePeople(isKnown: model.person != nil)
        }
        if let person = model.person {
          if let notice = model.notice { PersonChanged(notice: notice) }
          step(person)
        } else if model.isGone {
          Text("Your bots do not know this person any more.")
            .font(Letters.second).foregroundStyle(Tint.text2).padding(.horizontal, Space.page)
            .accessibilityIdentifier("person.gone")
        } else if let problem = model.problem, workspace.link.isLive {
          VStack(alignment: .leading, spacing: Space.s) {
            Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.text2)
            QuietAction(.tryNow, id: "person.again") { Task { await model.read() } }
          }
          .padding(.horizontal, Space.page)
        } else if workspace.link.isLive {
          ComingRows("This person is on their way")
        }
      }
      .padding(.top, Space.l)
    } buttons: {
      switch model.person == nil ? .looking : model.step {
      case .looking: EmptyView()
      case .picking: cancel
      case .joining:
        Pill("Make them one", size: .large, id: "person.join") { run { try await model.join() } }
          .disabled(!isIdle || !model.canJoin)
        cancel
      case .splitting:
        Pill("Make them two", size: .large, id: "person.split") { run { try await model.split() } }
          .disabled(!isIdle || !model.canSplit)
        cancel
      }
    }
    .task { await model.showCopy() }
    .onChange(of: workspace.purges) {
      model.letGo()
      others.letGo()
      voices.letGo()
    }
    .rereads(workspace, stage, on: workspace.readings()) {
      await model.read()
      await voices.read()
      if model.step == .picking { await others.read() }
    }
  }

  private var isIdle: Bool { workspace.link.isLive && !model.isBusy && model.canChange }

  private var cancel: some View {
    WordButton("Cancel", id: "person.cancel") { turn(to: .looking) }.disabled(model.isBusy)
  }

  @ViewBuilder private func step(_ person: KnownPerson) -> some View {
    switch model.step {
    case .looking:
      if let done = model.done { said(done) }
      PersonRecord(
        person: person, voice: person.voicePin.map { voices.name(of: $0) },
        defaultVoice: (voices.audiences?.defaults[model.space]).map { voices.name(of: $0) },
        offered: PersonModel.offered(
          voices.voices ?? [], voices.audiences, in: model.space, but: person.voicePin),
        isIdle: isIdle
      ) { act in
        switch act {
        case .voice(let voice): run { try await model.pin(voice) }
        case .join: turn(to: .picking)
        case .split: turn(to: .splitting([]))
        }
      }
    case .picking:
      StepHead("Who else are they?")
      PeopleFound(
        model: others, isLive: workspace.link.isLive, isTyping: $isTyping, id: "person.other",
        without: person.entityId
      ) { turn(to: .joining($0)) }
    case .joining(let other):
      JoinWords(
        into: person, from: other, defaultVoice: voices.audiences?.defaults[model.space],
        voice: { voices.name(of: $0) }, kept: model.keptName, keep: { model.keepName(of: $0) })
    case .splitting(let picked):
      SplitWords(
        person: person, picked: picked,
        after: model.preview.map {
          PersonWords.afterSplitting($0.parts, useFormerName: $0.usesFormerName) {
            voices.name(of: $0)
          }
        } ?? [],
        preview: model.preview, toggleName: { model.toggleFormerName() }
      ) { model.toggle($0) }
      .task(id: model.question) { await model.readPreview() }
      if model.question != nil, model.preview == nil, let problem = model.previewProblem,
        workspace.link.isLive
      {
        VStack(alignment: .leading, spacing: Space.s) {
          Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.text2)
          QuietAction(.tryNow, id: "person.split.again") { Task { await model.readPreview() } }
        }
        .padding(.horizontal, Space.page)
      }
    }
  }

  private func said(_ done: PersonModel.Done) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      switch done {
      case .joined: Text("They are one person now.")
      case .split(let other):
        Text("They are two people now.")
        QuietAction(to: Text("Open the other one"), id: "person.open_other") {
          go(.person(other.entityId, in: model.space))
        }
      }
    }
    .font(Letters.second).foregroundStyle(Tint.text2)
    .padding(.horizontal, Space.page)
    .accessibilityElement(children: .contain).accessibilityIdentifier("person.done")
  }

  private func turn(to step: PersonModel.Step) {
    isTyping = false
    withAnimation(Motion.unless(reduceMotion, Motion.settle)) { model.step = step }
    switch step {
    case .picking: Task { await others.read() }
    // The list may be older than the person of this page.
    case .joining: Task { await model.read() }
    case .looking, .splitting: break
    }
  }

  private func run(_ work: @escaping @MainActor () async throws -> Void) {
    Task {
      do { try await work() } catch is CancellationError {} catch {
        stage.problem = Words.problem(error)
      }
    }
  }
}

enum PersonAct {
  /// Nil: the one that goes with who they are.
  case voice(Slug?)
  case join, split
}

/// Above what the owner decides on, when it is no longer what they had before them.
struct PersonChanged: View {
  let notice: PersonModel.Notice

  var body: some View {
    Text(verbatim: notice.words)
      .font(Letters.second).foregroundStyle(Tint.text2)
      .fixedSize(horizontal: false, vertical: true)
      .padding(.horizontal, Space.page)
      .accessibilityIdentifier("person.changed")
  }
}

private struct StepHead: View {
  private let title: LocalizedStringKey
  init(_ title: LocalizedStringKey) { self.title = title }

  var body: some View {
    Text(title).font(Letters.heading).foregroundStyle(Tint.ink)
      .fixedSize(horizontal: false, vertical: true)
      .accessibilityAddTraits(.isHeader)
      .padding(.horizontal, Space.page)
  }
}

/// Who they are, where they are written to, and in which voice.
struct PersonRecord: View {
  let person: KnownPerson
  /// The name of the voice that is theirs alone.
  let voice: String?
  /// The name of the voice for people of whom nobody has said who they are.
  let defaultVoice: String?
  let offered: [VoicesModel.Voice]
  let isIdle: Bool
  let act: (PersonAct) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: Space.l) {
      VStack(alignment: .leading, spacing: Space.xs) {
        Text(address: MarkedText.attributed(PersonWords.name(person)))
          .font(Letters.title).foregroundStyle(Tint.ink).accessibilityAddTraits(.isHeader)
        Text(verbatim: PersonWords.source(person)).font(Letters.second).foregroundStyle(Tint.text2)
        Text(verbatim: PersonWords.kind(person)).font(Letters.second).foregroundStyle(Tint.text2)
      }
      .fixedSize(horizontal: false, vertical: true)
      .padding(.horizontal, Space.page)
      VStack(alignment: .leading, spacing: 0) {
        Sentence {
          Text("Your bots write to them in")
          InlinePill(voice ?? "the usual voice", id: "person.voice") {
            if voice != nil { Button("Usual voice") { act(.voice(nil)) } }
            ForEach(offered) { voice in Button(voice.name) { act(.voice(voice.slug)) } }
          }
          .disabled(!isIdle)
        }
        .font(Letters.message).foregroundStyle(Tint.ink)
        Text(verbatim: PersonWords.voice(person, defaultVoice: defaultVoice))
          .font(Letters.small).foregroundStyle(Tint.text2)
          .fixedSize(horizontal: false, vertical: true)
      }
      .padding(.horizontal, Space.page)
      VStack(alignment: .leading, spacing: 0) {
        let addresses = person.addressesBelowName
        if !addresses.isEmpty || person.handles.isEmpty { GroupLabel("Addresses") }
        if person.handles.isEmpty {
          Text("No address yet").font(Letters.second).foregroundStyle(Tint.text2)
            .padding(.horizontal, Space.page).padding(.vertical, Space.s)
        }
        ForEach(addresses, id: \.self) { handle in
          VStack(alignment: .leading, spacing: 0) {
            Text(address: MarkedText.attributed(PersonWords.address(handle)))
              .font(Letters.message)
              .foregroundStyle(handle.old == true ? Tint.text2 : Tint.ink)
            if let about = PersonWords.about(handle) {
              Text(verbatim: about).font(Letters.small).foregroundStyle(Tint.text2)
            }
          }
          .fixedSize(horizontal: false, vertical: true)
          .padding(.horizontal, Space.page).padding(.vertical, Space.s)
          .accessibilityElement(children: .combine)
        }
        GroupLabel("Is this right?")
        way("The same as somebody else", "Two entries become one", id: "person.same") {
          act(.join)
        }
        if person.shares.count > 1 {
          way(
            "Two people in one",
            person.handles.count > 1
              ? "Some addresses are somebody else’s" : "One of them is somebody else",
            id: "person.two"
          ) { act(.split) }
        }
      }
    }
  }

  private func way(
    _ title: LocalizedStringKey, _ line: LocalizedStringKey, id: String,
    action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      ListRow(Text(title), line: Text(line), isBeside: true) {
        EmptyView()
      } end: {
        Image(systemName: "chevron.right").font(Letters.chevron).accessibilityHidden(true)
      }
      .multilineTextAlignment(.leading)
    }
    .buttonStyle(RowStyle())
    .disabled(!isIdle)
    .accessibilityElement(children: .combine).accessibilityIdentifier(id)
  }
}

/// Both records beside each other, and what the one is after it.
struct JoinWords: View {
  let into: KnownPerson
  let from: KnownPerson
  let defaultVoice: Slug?
  let voice: (Slug) -> String
  /// Whose name the owner has picked, where they gave both of them one.
  var kept: EntityId?
  var keep: (EntityId) -> Void = { _ in }
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    let layout =
      textSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(spacing: Space.m)) : AnyLayout(HStackLayout(spacing: Space.m))
    VStack(alignment: .leading, spacing: Space.l) {
      StepHead("Are they one person?")
      layout {
        record(into)
        record(from)
      }
      .fixedSize(horizontal: false, vertical: true)
      .padding(.horizontal, Space.page)
      if from.asksForName {
        VStack(alignment: .leading, spacing: 0) {
          GroupLabel("Which name stays?")
          ForEach([into, from]) { one in
            AnswerRow(
              Text(address: MarkedText.attributed(PersonWords.name(one))),
              isPicked: kept == one.entityId, id: "person.name.\(one.entityId)"
            ) { keep(one.entityId) }
          }
          .padding(.horizontal, Space.page)
        }
      }
      WhatChanges(
        lines: PersonWords.afterJoining(into, from, defaultVoice: defaultVoice, voice: voice))
    }
  }

  private func record(_ person: KnownPerson) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text(address: MarkedText.attributed(PersonWords.name(person))).font(Letters.message.semibold)
        .foregroundStyle(Tint.ink)
      ForEach(person.addressesBelowName, id: \.self) { handle in
        Text(address: MarkedText.attributed(PersonWords.marked(handle)))
      }
      if person.handles.isEmpty { Text("No address yet") }
      Text(verbatim: PersonWords.source(person))
      Text(verbatim: PersonWords.kind(person))
      if let pin = person.voicePin { Text(verbatim: "You chose the voice “\(voice(pin))”.") }
    }
    .font(Letters.second).foregroundStyle(Tint.text2)
    .multilineTextAlignment(.leading)
    .padding(Space.card)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .ground(.card)
    .accessibilityElement(children: .combine)
  }
}

/// The addresses, and whoever has none, of which the owner picks what is the other person’s.
struct SplitWords: View {
  let person: KnownPerson
  let picked: Set<KnownPerson.Share>
  /// What each of the two will have. Empty until the Mac has said it.
  let after: [String]
  var preview: PersonModel.Preview? = nil
  var toggleName: (() -> Void)? = nil
  let toggle: (KnownPerson.Share) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: Space.l) {
      StepHead("Which are somebody else’s?")
      VStack(alignment: .leading, spacing: 0) {
        ForEach(person.shares, id: \.self) { share in
          AnswerRow(
            Text(address: MarkedText.attributed(PersonWords.share(share))),
            line: PersonWords.about(share).map { Text(verbatim: $0) },
            isPicked: picked.contains(share), id: "person.address.\(share.sent)"
          ) { toggle(share) }
        }
      }
      .padding(.horizontal, Space.page)
      if picked.count == person.shares.count {
        Text(
          address: MarkedText.attributed(
            person.withoutAddress == nil
              ? "One address has to stay with \(PersonWords.name(person))."
              : "One of these has to stay as it is.")
        )
        .font(Letters.second).foregroundStyle(Tint.text2).padding(.horizontal, Space.page)
        .accessibilityIdentifier("person.all_picked")
      }
      if let preview, let person = preview.former, let name = person.formerName, let toggleName {
        AnswerRow(
          Text(address: MarkedText.attributed("Formerly “\(name)”?")),
          line: Text(address: MarkedText.attributed("Use this name for \(person.name)")),
          isPicked: preview.usesFormerName, id: "person.former", action: toggleName
        )
        .padding(.horizontal, Space.page)
      }
      WhatChanges(lines: after)
    }
  }
}

private struct WhatChanges: View {
  let lines: [String]

  var body: some View {
    if !lines.isEmpty {
      VStack(alignment: .leading, spacing: 0) {
        GroupLabel("What changes")
        Facts {
          ForEach(lines, id: \.self) { line in
            Text(address: MarkedText.attributed(line)).font(Letters.message)
              .foregroundStyle(Tint.ink).multilineTextAlignment(.leading)
              .fixedSize(horizontal: false, vertical: true)
              .frame(maxWidth: .infinity, alignment: .leading)
              .padding(.vertical, Space.ten)
          }
        }
        .padding(.horizontal, Space.page)
      }
      .accessibilityElement(children: .contain).accessibilityIdentifier("person.changes")
    }
  }
}
