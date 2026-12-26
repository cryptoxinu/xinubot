import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// What will be deleted for good, before the owner signs it. Opened with the ids of what goes, one on each line.
public enum PurgeSurface: Surface {
  public static let id = "purge"

  public static func screen(
    _ parameters: [String: String], _ context: SurfaceContext
  ) -> some View {
    let refs = (parameters["refs"] ?? "").split(separator: "\n").map(String.init)
    return PurgeLoader(refs: refs, stage: context.stage)
  }
}

private struct PurgeLoader: View {
  let refs: [String]
  let stage: Stage
  @State private var list: PurgeList?
  @State private var problem: String?

  var body: some View {
    if let list {
      PurgeSheet(list: list, now: Date()) {
        stage.surface = nil
      } purge: { ticked in
        // One sheet at a time: the one for the signature takes the place of this one.
        stage.surface = nil
        let body = OwnerPurge(
          expiresAt: 0, epoch: 0, deviceId: "", nonce: "", refs: list.refs(refs, ticked: ticked))
        Task { await stage.perform(.sign(.owner(.purge(body))), card: nil) }
      }
    } else {
      FittedSheet(id: "purge") {
        SheetQuestion(question: problem == nil ? "One moment" : "This cannot be shown")
        Text(problem ?? "Looking for every place that has it")
          .font(Letters.second).foregroundStyle(Tint.text2).padding(.top, Space.xs)
      } foot: { _ in
        SheetWord("Cancel", id: "purge.close") { stage.surface = nil }
      }
      .task { await load() }
    }
  }

  private func load() async {
    do {
      list = try JSONDecoder().decode(
        PurgeList.self, from: await stage.host.read(PurgeList.path(refs)))
    } catch is CancellationError {} catch { problem = Words.problem(error) }
  }
}

/// Four groups: what goes, what has the same text and goes with a tick, what might belong to it, and what no purge
/// reaches.
struct PurgeSheet: View {
  private let list: PurgeList
  private let now: Date
  private let close: () -> Void
  private let purge: (Set<String>) -> Void
  @State private var ticked: Set<String>

  init(
    list: PurgeList, now: Date, ticked: Set<String> = [], close: @escaping () -> Void,
    purge: @escaping (Set<String>) -> Void
  ) {
    self.list = list
    self.now = now
    self.close = close
    self.purge = purge
    _ticked = State(initialValue: ticked)
  }

  var body: some View {
    FittedSheet(id: "purge") {
      PurgePage(list: list, now: now, ticked: $ticked)
    } foot: { _ in
      PurgeFoot(canPurge: !list.items.isEmpty, close: close) { purge(ticked) }
    }
  }
}

struct PurgePage: View {
  let list: PurgeList
  let now: Date
  @Binding var ticked: Set<String>

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      SheetQuestion(question: "Delete this for good?")
      Text("It goes from this Mac, with every earlier version of it. Nobody can bring it back.")
        .font(Letters.second).foregroundStyle(Tint.text2).padding(.top, Space.xs)
      if list.items.isEmpty {
        Text("It is no longer there.").font(Letters.message).padding(.top, Space.l)
      }
      PurgeGroup("This goes", items: list.items, id: "purge.goes") { PurgeRow($0, now: now) }
      PurgeGroup(
        "The same words, elsewhere", note: "Tick what should go too.", items: list.places,
        id: "purge.places", row: tick)
      PurgeGroup(
        "Might belong to it, not taken",
        note:
          "Only a short part matches, so they may be about something else. Each stays unless you tick it.",
        items: list.mayHold, id: "purge.may_hold", row: tick)
      if !list.limits.isEmpty {
        PurgeTitle("Not reached from here")
        VStack(alignment: .leading, spacing: Space.s) {
          ForEach(list.limits, id: \.self) { Text(MarkedText.attributed($0)).exactly() }
        }
        .font(Letters.second).foregroundStyle(Tint.text2).padding(.top, Space.xs)
      }
    }
    .fixedSize(horizontal: false, vertical: true)
  }

  private func tick(_ item: PurgeList.Item) -> some View {
    AnswerRow(
      Text(MarkedText.attributed(item.name(now: now))).exactly(),
      line: Text(MarkedText.attributed(item.preview)).exactly(),
      isPicked: ticked.contains(item.ref), id: "purge.tick.\(item.ref)"
    ) {
      if ticked.remove(item.ref) == nil { ticked.insert(item.ref) }
    }
  }
}

private struct PurgeTitle: View {
  let title: LocalizedStringKey

  init(_ title: LocalizedStringKey) { self.title = title }

  var body: some View {
    Text(title).font(Letters.second.semibold).foregroundStyle(Tint.ink)
      .accessibilityAddTraits(.isHeader).padding(.top, Space.xl)
  }
}

/// A long group shows its beginning, and all of it after a tap.
private struct PurgeGroup<Row: View>: View {
  private let title: LocalizedStringKey
  private let note: LocalizedStringKey?
  private let items: [PurgeList.Item]
  private let id: String
  private let row: (PurgeList.Item) -> Row
  @State private var isWhole = false
  private let few = 6

  init(
    _ title: LocalizedStringKey, note: LocalizedStringKey? = nil, items: [PurgeList.Item],
    id: String, @ViewBuilder row: @escaping (PurgeList.Item) -> Row
  ) {
    self.title = title
    self.note = note
    self.items = items
    self.id = id
    self.row = row
  }

  var body: some View {
    if !items.isEmpty {
      VStack(alignment: .leading, spacing: 0) {
        PurgeTitle(title)
        if let note {
          Text(note).font(Letters.second).foregroundStyle(Tint.text2).padding(.top, Space.hair)
        }
        Facts { ForEach(isWhole ? items : Array(items.prefix(few))) { row($0) } }
          .padding(.top, Space.xs)
        if !isWhole, items.count > few {
          QuietAction(to: Text("All \(items.count)"), id: "\(id).all") { isWhole = true }
            .frame(minHeight: Size.touch)
        }
      }
      .accessibilityElement(children: .contain).accessibilityIdentifier(id)
    }
  }
}

/// What goes whether it is ticked or not.
private struct PurgeRow: View {
  let item: PurgeList.Item
  let now: Date

  init(_ item: PurgeList.Item, now: Date) {
    self.item = item
    self.now = now
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text(MarkedText.attributed(item.name(now: now))).exactly().font(Letters.message.medium)
        .foregroundStyle(Tint.ink)
      if !item.preview.isEmpty {
        Text(MarkedText.attributed(item.preview)).exactly().font(Letters.second)
          .foregroundStyle(Tint.text2)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.vertical, Space.m)
    .accessibilityElement(children: .combine)
  }
}

struct PurgeFoot: View {
  let canPurge: Bool
  let close: () -> Void
  let purge: () -> Void

  var body: some View {
    VStack(spacing: Space.tight) {
      Pill("Delete for good", .danger, size: .large, id: "purge.delete", action: purge)
        .disabled(!canPurge)
      SheetWord("Cancel", id: "purge.close", action: close)
    }
    .padding(.top, Corner.menu)
    .dynamicTypeSize(...DynamicTypeSize.accessibility2)
  }
}
