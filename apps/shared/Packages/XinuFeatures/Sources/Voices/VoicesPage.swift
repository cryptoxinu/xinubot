import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// The voices: what each has learnt from, and who hears it.
@MainActor @Observable
final class VoicesModel {
  struct Voice: Equatable, Identifiable {
    let slug: Slug
    var name: String
    var samples: [VoiceSample]
    var id: Slug { slug }
  }

  /// What the page read, in the form in which this device keeps it.
  private struct Files: Codable, Sendable {
    var paths: [String]
    var names: [Slug: String] = [:]
    var audiences: JSONObject?
  }

  struct Held {
    let voices: [Voice]
    let audiences: Audiences?
    let purges: Int
  }

  /// Shown only while nothing was removed since. `letGo` takes it out of the memory as well.
  private(set) var held: Held?
  /// Nothing of before a removal.
  private var shown: Held? { held.flatMap { workspace.isClean($0.purges) ? $0 : nil } }
  var voices: [Voice]? { shown?.voices }
  var audiences: Audiences? { shown?.audiences }
  private(set) var problem: String?
  @ObservationIgnored private var purges: Int
  @ObservationIgnored private let workspace: Workspace

  init(_ workspace: Workspace) {
    self.workspace = workspace
    purges = workspace.purges
  }

  /// Something was removed: the names and texts of before go at once, also while the Mac is away.
  func letGo() {
    guard purges != workspace.purges else { return }
    (purges, held) = (workspace.purges, nil)
  }

  func read() async {
    letGo()
    do {
      let read = try await workspace.readList("voices", at: Date.now.millis) { try await files() }
      letGo()
      let files = read.list
      let voices = Self.voices(files.paths).map { slug in
        Voice(
          slug: slug, name: files.names[slug] ?? Words.space(slug),
          samples: Self.samples(of: slug, files.paths))
      }
      held = Held(
        voices: voices, audiences: files.audiences.flatMap { Audiences($0) }, purges: read.purges)
      problem = nil
    } catch is CancellationError { letGo() } catch {
      letGo()
      problem = Words.problem(error)
    }
  }

  private func files() async throws -> Files {
    let paths = (try await workspace.homeFile(HomePath.voices).files ?? []).map(\.path)
    var files = Files(paths: paths)
    for slug in Self.voices(paths) {
      let card = try await workspace.homeFile(HomePath.card(slug))
      if case .object(let fields)? = card.data, case .string(let name)? = fields["name"] {
        files.names[slug] = name
      }
    }
    let map = try await workspace.homeFile(HomePath.audiences)
    if case .object(let values)? = map.data { files.audiences = values }
    return files
  }

  func name(of voice: Slug) -> String {
    voices?.first { $0.slug == voice }?.name ?? Words.space(voice)
  }

  static func voices(_ paths: [String]) -> [Slug] {
    paths.compactMap { path in
      let parts = path.split(separator: "/").map(String.init)
      return parts.count == 4 && parts[3] == "CARD.md" ? parts[2] : nil
    }
  }

  static func samples(of voice: Slug, _ paths: [String]) -> [VoiceSample] {
    paths.filter { $0.hasPrefix(HomePath.exemplars(voice) + "/") && $0.hasSuffix(".md") }
      .map(VoiceSample.init)
  }
}

struct VoicesPage: View {
  let workspace: Workspace
  let roster: RosterModel
  let stage: Stage
  let go: (Place) -> Void
  @State private var model: VoicesModel

  init(
    workspace: Workspace, roster: RosterModel, stage: Stage, go: @escaping (Place) -> Void
  ) {
    self.workspace = workspace
    self.roster = roster
    self.stage = stage
    self.go = go
    _model = State(initialValue: VoicesModel(workspace))
  }

  var body: some View {
    SidePage("Your voices", id: "voices") {
      LazyVStack(alignment: .leading, spacing: 0) {
        if let voices = model.voices {
          Text(
            "How your bots write in your name. The more of your own texts a voice has seen, the more it sounds like you."
          )
          .font(Letters.second).foregroundStyle(Tint.text2).padding(.horizontal, Space.page)
          VStack(alignment: .leading, spacing: Space.s) {
            if !offered.isEmpty {
              QuietAction(
                to: Text(
                  offered.count == 1
                    ? "Texts for 1 voice wait for your yes"
                    : "Texts for \(offered.count) voices wait for your yes"),
                id: "voices.offered"
              ) { go(.suggestions) }
            }
            if model.audiences != nil {
              QuietAction(to: Text("Who hears which voice"), id: "voices.audiences") {
                go(.audiences)
              }
            }
          }
          .padding(.horizontal, Space.page).padding(.top, Space.l)
          ForEach(groups(voices), id: \.title) { group in
            GroupLabel("\(group.title)")
            ForEach(group.voices) { row($0) }
          }
        } else if let problem = model.problem
          ?? (workspace.link.isOutOfReach
            ? "Your Mac cannot be reached, and your voices are only there." : nil)
        {
          Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.text2)
            .padding(.horizontal, Space.page)
        } else {
          ComingRows("Your voices are on their way")
        }
      }
      .padding(.top, Space.l)
    } buttons: {
    }
    .rereads(workspace, stage, on: workspace.readings(workspace.news.rules)) {
      await model.read()
      await roster.suggestions.load()
    }
    .onChange(of: workspace.purges) { model.letGo() }
  }

  private var offered: [ProposalRecord] {
    roster.suggestions.all.filter { $0.kind == .exemplar }
  }

  private struct Group {
    let title: String
    let voices: [VoicesModel.Voice]
  }

  /// By space. One that nobody hears, like the voice in which a bot talks with its owner, comes last.
  private func groups(_ voices: [VoicesModel.Voice]) -> [Group] {
    let heard = Dictionary(grouping: voices) { voice -> String? in
      model.audiences?.space(of: voice.slug)
    }
    let spaces: [String] = heard.keys.compactMap(\.self).sorted { one, other in
      let (isOwn, isOtherOwn) = (one == "personal", other == "personal")
      return isOwn == isOtherOwn ? one < other : isOwn
    }
    var groups: [Group] = spaces.map { space in
      Group(title: Words.space(space), voices: heard[space] ?? [])
    }
    if let rest = heard[nil] { groups.append(Group(title: "Other", voices: rest)) }
    return groups
  }

  private func row(_ voice: VoicesModel.Voice) -> some View {
    Button {
      go(.voice(voice.slug))
    } label: {
      ListRow(Text(verbatim: voice.name), line: Text(verbatim: line(voice))) {
        EmptyView()
      } end: {
        Image(systemName: "chevron.right").font(Letters.chevron).accessibilityHidden(true)
      }
    }
    .buttonStyle(RowStyle())
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("voice.\(voice.slug)")
  }

  private func line(_ voice: VoicesModel.Voice) -> String {
    guard model.audiences?.space(of: voice.slug) != nil else { return "To you, in your talks" }
    return switch voice.samples.count {
    case 0: "No texts of yours yet"
    case let count where count < VoiceNeeds.toSend:
      "\(count) of \(VoiceNeeds.toSend) texts of yours"
    case let count: "\(count) texts of yours"
    }
  }
}
