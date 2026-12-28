import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

enum AudienceWords {
  private static let known: [Slug: (name: String, one: String)] = [
    "investor": ("Investors", "an investor"),
    "customer": ("Customers", "a customer"),
    "vendor": ("Business partners", "a business partner"),
    "colleague": ("Colleagues", "a colleague"),
    "cold_outreach": ("New contacts", "a new contact"),
    "family": ("Family", "family"),
    "friend": ("Friends", "a friend"),
    "logistics": ("Helpers in daily life", "a helper in daily life"),
  ]

  static func name(_ audience: Slug) -> String {
    known[audience]?.name ?? first(audience.replacing("-", with: " ").replacing("_", with: " "))
  }
  static func one(_ audience: Slug) -> String { known[audience]?.one ?? name(audience) }

  private static func first(_ text: String) -> String {
    text.prefix(1).uppercased() + text.dropFirst()
  }

  static func channel(_ channel: String) -> String {
    switch channel {
    case "mail": "email"
    case "slack": "Slack"
    default: Words.space(channel)
    }
  }
}

/// Who somebody can be to the owner, and which voice they hear: a list and a map, never the file itself.
struct AudiencesPage: View {
  let workspace: Workspace
  let stage: Stage
  let go: (Place) -> Void
  @State private var model: HomeFileModel
  @State private var voices: VoicesModel
  @State private var open: Slug?
  @State private var newName = ""
  @State private var isAdding = false
  @FocusState private var isNaming: Bool

  init(workspace: Workspace, stage: Stage, go: @escaping (Place) -> Void) {
    self.workspace = workspace
    self.stage = stage
    self.go = go
    _model = State(
      initialValue: HomeFileModel(HomePath.audiences, workspace: workspace, stage: stage))
    _voices = State(initialValue: VoicesModel(workspace))
  }

  var body: some View {
    SidePage("Who hears which voice", id: "audiences") {
      LazyVStack(alignment: .leading, spacing: 0) {
        VStack(alignment: .leading, spacing: Space.l) {
          FileRead(model: model, workspace: workspace) {
            if all == nil {
              Text(
                "This list was changed by hand in a way that this app does not know. Its file is on your Mac."
              )
              .font(Letters.second).foregroundStyle(Tint.text2)
            }
          }
        }
        .padding(.horizontal, Space.page)
        if let all {
          ForEach(["personal", "work"], id: \.self) { map(of: $0, all) }
          GroupLabel("Kinds of people")
          ForEach(all.audiences) { kind($0, all) }
          adding(all).padding(.horizontal, Space.page).padding(.top, Space.m)
          HistoryLink(path: HomePath.audiences, go: go)
            .padding(.horizontal, Space.page).padding(.top, Space.xl)
        }
      }
      .padding(.top, Space.l)
    } buttons: {
      FileSave(model: model, workspace: workspace)
    }
    .rereads(workspace, stage, on: workspace.readings(workspace.news.rules)) {
      await model.read()
      await voices.read()
    }
    .onChange(of: workspace.purges) { voices.letGo() }
  }

  private var all: Audiences? { model.file == nil ? nil : Audiences(model.values) }

  // MARK: The map

  @ViewBuilder private func map(of space: Slug, _ all: Audiences) -> some View {
    GroupLabel("\(Words.space(space))")
    ForEach(all.map.filter { $0.space == space }) { row in
      Sentence {
        Text(verbatim: AudienceWords.name(row.audience))
        if let channel = row.channel, !row.isEverywhere {
          Text("by \(AudienceWords.channel(channel))")
        }
        Text("hear")
        voicePill(row.voice, in: space, all, id: "audience.\(row.id)") { voice in
          change(all.map.map { $0.id == row.id ? with($0, voice) : $0 })
        } more: {
          Button("Nobody: use the voice for everybody else") {
            change(all.map.filter { $0.id != row.id })
          }
        }
      }
      .font(Letters.message).foregroundStyle(Tint.ink)
      .padding(.horizontal, Space.page).padding(.vertical, Space.s)
    }
    Sentence {
      Text("Everybody else hears")
      voicePill(all.defaults[space] ?? "", in: space, all, id: "audience.\(space).default") {
        model.set(["defaults", space], to: .string($0))
      } more: {
      }
    }
    .font(Letters.message).foregroundStyle(Tint.ink)
    .padding(.horizontal, Space.page).padding(.vertical, Space.s)
    let missing = all.audiences.filter { one in
      !all.map.contains { $0.space == space && $0.audience == one.slug }
    }
    if !missing.isEmpty, let voice = all.defaults[space] {
      Menu {
        ForEach(missing) { one in
          Button(AudienceWords.name(one.slug)) {
            change(
              all.map + [
                Audiences.Row(space: space, channel: "*", audience: one.slug, voice: voice)
              ])
          }
        }
      } label: {
        PillWords(title: Text("Add a kind of people"), symbol: "plus")
          .font(Letters.second.medium).foregroundStyle(Tint.ink)
      }
      .buttonStyle(.plain).accessibilityIdentifier("audience.\(space).add")
      .padding(.horizontal, Space.page).padding(.vertical, Space.s)
    }
  }

  /// Only the voices of that space, and those that nobody hears yet: one never stands in two spaces.
  private func voicePill<More: View>(
    _ now: Slug, in space: Slug, _ all: Audiences, id: String, pick: @escaping (Slug) -> Void,
    @ViewBuilder more: () -> More
  ) -> some View {
    let offered = (voices.voices ?? []).filter { voice in
      voice.slug != now && voice.slug != Self.ownTalks
        && [nil, space].contains(all.space(of: voice.slug))
    }
    let more = more()
    return InlinePill(voices.name(of: now), id: id) {
      ForEach(offered) { voice in Button(voice.name) { pick(voice.slug) } }
      more
    }
  }

  /// The voice in which a bot talks with its owner.
  static let ownTalks = "owner-chat"

  private func with(_ row: Audiences.Row, _ voice: Slug) -> Audiences.Row {
    var row = row
    row.voice = voice
    return row
  }

  private func change(_ map: [Audiences.Row]) { model.set(["map"], to: Audiences.value(map)) }

  // MARK: The list

  @ViewBuilder private func kind(_ one: Audiences.Audience, _ all: Audiences) -> some View {
    let isOpen = open == one.slug
    Button {
      open = isOpen ? nil : one.slug
    } label: {
      ListRow(
        Text(verbatim: AudienceWords.name(one.slug)),
        line: one.description.map(MarkedText.attributed).map(Text.init)
      ) {
        EmptyView()
      } end: {
        Image(systemName: isOpen ? "chevron.down" : "chevron.right").font(Letters.chevron)
          .accessibilityHidden(true)
      }
    }
    .buttonStyle(RowStyle())
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("kind.\(one.slug)")
    if isOpen {
      VStack(alignment: .leading, spacing: Space.l) {
        TextField(
          "Who they are to you",
          text: Binding {
            one.description ?? ""
          } set: { new in
            edit(one.slug, all) { $0.description = new.isEmpty ? nil : new }
          }, axis: .vertical
        )
        .entryLook().accessibilityIdentifier("kind.description")
        LinesField(
          title: "What you call them, so that “text my landlord” needs no question",
          prompt: "One word on each line", id: "kind.words",
          lines: Binding {
            one.words ?? []
          } set: { new in
            edit(one.slug, all) { $0.words = new }
          })
        WordButton("Remove this kind", .danger, id: "kind.remove") {
          open = nil
          // Nobody can hear a voice as somebody who is not in the list.
          model.set(
            ["audiences"], to: Audiences.value(all.audiences.filter { $0.slug != one.slug }))
          change(all.map.filter { $0.audience != one.slug })
        }
      }
      .font(Letters.second).foregroundStyle(Tint.ink)
      .padding(.horizontal, Space.page).padding(.bottom, Space.l)
    }
  }

  private func edit(
    _ slug: Slug, _ all: Audiences, _ change: (inout Audiences.Audience) -> Void
  ) {
    let new = all.audiences.map { one in
      var one = one
      if one.slug == slug { change(&one) }
      return one
    }
    model.set(["audiences"], to: Audiences.value(new))
  }

  @ViewBuilder private func adding(_ all: Audiences) -> some View {
    if isAdding {
      let slug = Audiences.slug(newName, among: all.audiences.map(\.slug))
      VStack(alignment: .leading, spacing: Space.m) {
        TextField("Old school friends", text: $newName).entryLook().focused($isNaming)
          .accessibilityLabel("The name of the new kind").accessibilityIdentifier("kind.name")
        Acts {
          WordButton("Cancel", id: "kind.close") { (isAdding, newName) = (false, "") }
        } main: {
          Pill("Add it", id: "kind.add") {
            guard let slug else { return }
            let new = Audiences.Audience(slug: slug, words: [])
            model.set(["audiences"], to: Audiences.value(all.audiences + [new]))
            (isAdding, newName, open) = (false, "", slug)
          }
          .disabled(slug == nil)
        }
      }
    } else {
      QuietAction(.add, id: "kind.new") {
        isAdding = true
        isNaming = true
      }
      .accessibilityLabel("Add a kind of people")
    }
  }
}
