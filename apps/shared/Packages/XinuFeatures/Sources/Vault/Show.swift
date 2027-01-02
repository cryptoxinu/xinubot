import Look
import SwiftUI
import XinuCompat
import XinuProtocol
import XinuSync

/// One item, open for a short while. It covers everything else, and it is gone with the app from the front.
struct ShowPage: View {
  let shown: ShownItem
  let item: VaultItem?
  let now: () -> Date
  var open: ((VaultFile) async throws -> Data)?
  let hide: () -> Void

  var body: some View {
    CountedValues(shown: shown, item: item, now: now, open: open)
      .safeAreaBar(edge: .top, spacing: 0) {
        HeaderBar {
          RoundButton("Hide", "xmark", id: "show.hide", action: hide)
        }
      }
      .background(Tint.canvas.ignoresSafeArea())
      .accessibilityElement(children: .contain).accessibilityIdentifier("show")
      .accessibilityAction(.escape, hide)
  }
}

/// The open values, counted down second by second until they hide.
struct CountedValues: View {
  let shown: ShownItem
  let item: VaultItem?
  let now: () -> Date
  var open: ((VaultFile) async throws -> Data)?

  var body: some View {
    TimelineView(.periodic(from: .now, by: 1)) { _ in
      ShownValues(shown: shown, item: item, now: now(), open: open)
    }
  }
}

/// The values in large letters, how long they stay, and "Copy".
struct ShownValues: View {
  let shown: ShownItem
  let item: VaultItem?
  let now: Date
  /// Brings the file of the item. Nil in a picture.
  var open: ((VaultFile) async throws -> Data)?
  var speaks = ReadAloud.isOn
  @State private var showsSeed = false
  @State private var copied: String?
  @AppStorage("vault.pictures.said") private var saidPictures = false
  @State private var saysPictures = false
  @Environment(\.dynamicTypeSize) private var textSize
  @Environment(\.talkGear) private var gear

  private struct Value: Identifiable {
    let id: String
    let name: String
    let text: String
    /// What the large letters are when they are not the value itself.
    var drawn: String?
  }

  var body: some View {
    let values = values
    let left = max(0, Int(shown.until.timeIntervalSince(now).rounded(.up)))
    VStack(spacing: Space.xl) {
      Spacer(minLength: 0)
      if let item {
        Text(verbatim: item.title).exactly().font(Letters.message.medium).lineLimit(2)
          .foregroundStyle(Tint.text2).accessibilityAddTraits(.isHeader)
      }
      if let earlier = shown.earlier {
        Text(verbatim: VaultWords.earlier(earlier)).font(Letters.small.medium)
          .foregroundStyle(Tint.danger).fixedSize(horizontal: false, vertical: true)
          .accessibilityIdentifier("show.earlier")
      }
      ViewThatFits(in: .vertical) {
        list(values)
        ScrollView { list(values) }
      }
      VStack(spacing: Space.ten) {
        ProgressBar(Double(left) / Double(max(1, shown.seconds))).frame(width: Size.tableColumn)
          .accessibilityHidden(true)
        Text("Hides in \(left) seconds").font(Letters.small).monospacedDigit()
          .foregroundStyle(Tint.text2).accessibilityIdentifier("show.left")
      }
      .fixedSize(horizontal: false, vertical: true)
      Spacer(minLength: 0)
      VStack(spacing: Space.m) {
        if values.count == 1, let value = values.first {
          Pill(size: .large, id: "show.copy") {
            copy(value)
          } words: {
            Text(copied == value.id ? "Copied" : "Copy")
          }
        }
        Text("Only you can see this.").font(Letters.small).foregroundStyle(Tint.text2)
        if saysPictures, let words = VaultWords.pictures() {
          Text(verbatim: words).font(Letters.small).foregroundStyle(Tint.text2)
            .accessibilityIdentifier("show.pictures")
        }
      }
      // The values scroll when the room is short, and these words are never cut.
      .fixedSize(horizontal: false, vertical: true)
    }
    .multilineTextAlignment(.center)
    .foregroundStyle(Tint.ink)
    .padding(.horizontal, Space.composer).padding(.vertical, Space.page)
    .frame(maxWidth: Size.column).frame(maxWidth: .infinity)
    .sensoryFeedback(.success, trigger: copied) { $1 != nil }
    .onAppear {
      saysPictures = !saidPictures
      saidPictures = true
    }
    .task(id: copied) {
      try? await Task.sleep(for: .seconds(2))
      if !Task.isCancelled { copied = nil }
    }
  }

  private var values: [Value] {
    let kind = item?.kind ?? .note
    return shown.fields.filter { $0.secret && $0.name != VaultFile.field }.flatMap {
      field -> [Value] in
      guard let text = shown.text(field.name) else { return [] }
      let name = VaultWords.field(field.name)
      guard field.name == "seed", let clock = TimeCode(text) else {
        let drawn = VaultWords.grouped(field.name, kind, text)
        return [Value(id: field.name, name: name, text: text, drawn: drawn)]
      }
      let digits = clock.digits(at: now)
      let half = digits.count / 2
      let code = Value(
        id: field.name, name: name, text: digits,
        drawn: "\(digits.prefix(half)) \(digits.dropFirst(half))")
      return showsSeed ? [code, Value(id: "seed.itself", name: "Its seed", text: text)] : [code]
    }
  }

  private func list(_ values: [Value]) -> some View {
    VStack(spacing: Space.xl) {
      ForEach(values) { value in
        VStack(spacing: Space.s) {
          Text(verbatim: value.name).font(Letters.second).foregroundStyle(Tint.text2)
          Text(verbatim: value.drawn ?? value.text).exactly()
            .font(value.text.count > Self.long ? Letters.code : Letters.secret)
            .dynamicTypeSize(...DynamicTypeSize.accessibility2)
            .fixedSize(horizontal: false, vertical: true)
            .keptOutOfPictures()
            .privacySensitive()
            // What keeps it out of pictures also hides it from VoiceOver, and the owner asked for it.
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(verbatim: value.text).speechSpellsOutCharacters())
            .accessibilityIdentifier("show.value.\(value.id)")
          if values.count > 1 {
            WordButton(copied == value.id ? "Copied" : "Copy", .ink, id: "show.copy.\(value.id)") {
              copy(value)
            }
          }
          if speaks, let output = gear?.output {
            ReadAloudButton(field: value.id, text: value.text, output: output)
          }
          if value.id == "seed", !showsSeed {
            WordButton("Show its seed", id: "show.seed") { showsSeed = true }
          }
        }
        .frame(maxWidth: .infinity)
      }
      if let file = shown.file { VaultFileView(file: file, open: open) }
    }
  }

  private func copy(_ value: Value) {
    Compat.copySecret(value.text, for: Self.copyTime)
    copied = value.id
  }

  /// So long the pasteboard has it (rule 13).
  static let copyTime = Duration.seconds(60)
  /// Longer ones are read and not typed.
  private static let long = 60
}

/// Lays the open item over everything, on every page of the app.
struct ShowLayer: ViewModifier {
  let workspace: Workspace

  func body(content: Content) -> some View {
    content.cover(item: shown) { shown in
      ShowPage(
        shown: shown, item: workspace.secrets.item(shown.id), now: workspace.now,
        open: { try await workspace.secrets.data(of: $0) }, hide: workspace.secrets.hide
      )
      .tint(Tint.ink)
    }
  }

  private var shown: Binding<ShownItem?> {
    Binding(
      // A sheet that has asked for it shows it by itself: over that one the system lays nothing else.
      get: { workspace.secrets.shown.flatMap { $0.isInPlace ? nil : $0 } },
      set: { if $0 == nil { workspace.secrets.hide() } })
  }
}
