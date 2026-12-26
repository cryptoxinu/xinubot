import Look
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// Where the owner writes. The field, the files that go with it, and one button that sends or stops.
struct Composer: View {
  @Bindable var model: ThreadModel
  let botName: String
  /// Files that fell onto the talk.
  @Binding var dropped: [URL]
  /// How much of the screen the system keeps at the bottom: the home bar, or the keyboard. The screen measures it: from
  /// here it would depend on the very gap that is made of it.
  let kept: CGFloat
  let openThread: (ThreadId) -> Void
  let didSend: () -> Void
  @State private var sent = 0
  @State private var picksPhotos = false
  @State private var picksFiles = false
  @State private var photos: [PhotosPickerItem] = []
  @State private var isLocked = false
  @Environment(\.dynamicTypeSize) private var textSize
  @Environment(Desk.self) private var desk: Desk?

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      if let other = model.other { offer(other) }
      TimelineView(.periodic(from: .now, by: 5)) { context in
        if model.offersNewThread(at: context.date) { newThread }
      }
      .fixedSize(horizontal: false, vertical: true)
      if let about = model.about { subject(about) }
      if let problem = model.problem {
        Text(problem).font(Letters.small).foregroundStyle(Tint.danger)
          .accessibilityIdentifier("composer.problem")
      }
      GlassEffectContainer(spacing: Space.s) {
        HStack(alignment: .bottom, spacing: Space.s) {
          add
          VStack(alignment: .leading, spacing: Space.s) {
            if isLocked {
              LockedEntry { secret in
                try await model.say(secret: secret)
                sent += 1
                didSend()
              } close: {
                isLocked = false
              }
            }
            field
          }
        }
      }
    }
    .padding(.horizontal, Compat.isPhone ? Space.composer : Space.xl)
    .padding(.top, Space.s)
    .padding(.bottom, gap)
    .frame(maxWidth: Size.column + 2 * Space.xl)
    .frame(maxWidth: .infinity)
    .photosPicker(
      isPresented: $picksPhotos, selection: $photos, maxSelectionCount: 10, matching: .images
    )
    .fileImporter(
      isPresented: $picksFiles, allowedContentTypes: [.item], allowsMultipleSelection: true
    ) { result in
      if case .success(let urls) = result { urls.forEach(take) }
    }
    .sensoryFeedback(.impact(weight: .light), trigger: sent)
    .onChange(of: dropped) { _, urls in
      guard !urls.isEmpty else { return }
      dropped = []
      urls.forEach(take)
    }
    .onChange(of: photos) { _, items in
      guard !items.isEmpty else { return }
      photos = []
      Task { for item in items { await take(item) } }
    }
  }

  /// The bar stands as far from the lower edge as from the sides, so it reaches into the part of the home bar. Over
  /// the keyboard it stands close.
  private var gap: CGFloat {
    guard Compat.isPhone else { return Space.l }
    return kept > Size.keyboard ? Space.s : Space.composer - kept
  }

  // MARK: Parts

  private var add: some View {
    Menu {
      Button("Photo", systemImage: "photo") { picksPhotos = true }
      Button("File", systemImage: "doc") { picksFiles = true }
      Divider()
      Button("Something secret", systemImage: "lock") { isLocked = true }
        .disabled(!model.workspace.link.isLive)
    } label: {
      RoundLabel("Add", "plus", side: Size.field)
    }
    .menuIndicator(.hidden).buttonStyle(.plain).help("Add a photo or a file")
    .accessibilityIdentifier("composer.add")
  }

  private var field: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      if !model.attachments.isEmpty { files }
      HStack(alignment: .bottom, spacing: Space.xs) {
        EntryView(
          text: $model.text, label: String(localized: "Ask \(botName)"),
          maxLines: Size.fieldLines, focus: desk?.writes, calls: model.calls,
          onChange: model.edited, onSubmit: send, onFiles: { $0.forEach(take) }
        )
        .disabled(desk?.isSigning == true)
        .overlay(alignment: .topLeading) {
          if model.text.isEmpty {
            Text(exactly: "Ask \(botName)").font(Letters.entry).foregroundStyle(Tint.text2)
              .allowsHitTesting(false).accessibilityHidden(true).nameLines()
          }
        }
        .padding(.vertical, Compat.isPhone ? Space.ten : Space.s)
        .frame(minHeight: textSize.isAccessibilitySize ? Size.fieldLargest : Size.field)
        actions
      }
    }
    .padding(.leading, Compat.isPhone ? Corner.menu : Space.card)
    .padding(.trailing, (Size.field - Size.fieldButton) / 2)
    .floating(.field)
  }

  /// While a run goes on Stop is always there: alone, or beside Send as soon as there is something to send.
  private var actions: some View {
    // The circles are smaller than what a finger hits, and that must not touch either.
    HStack(spacing: Size.field - Size.fieldButton + Space.m) {
      if model.canStop {
        button(.stop, "Stop", id: "composer.stop", isReady: !model.isStopping) {
          Task { await model.stop() }
        }
        .keyboardShortcut(".", modifiers: .command).help("Stop")
      }
      // Under the lock the words go together with what is secret, by the button up there.
      if model.offersSend, !isLocked {
        button(.send, "Send", id: "composer.send", isReady: model.canSend, act: send)
      }
    }
    .padding(.bottom, (Size.field - Size.fieldButton) / 2)
  }

  private func button(
    _ kind: ComposerButton.Act, _ name: LocalizedStringKey, id: String, isReady: Bool = true,
    act: @escaping () -> Void
  ) -> some View {
    Button(action: act) { ComposerButton(kind, isReady: isReady).accessibilityLabel(name) }
      .buttonStyle(.plain)
      .disabled(!isReady)
      .accessibilityIdentifier(id)
  }

  private var files: some View {
    ScrollView(.horizontal) {
      HStack(spacing: Space.s) {
        ForEach(model.attachments, id: \.blob) { file in
          HStack(spacing: Space.xs) {
            Image(systemName: ShownFile(file).isPicture ? "photo" : "doc.text").foregroundStyle(
              Tint.ink
            )
            .accessibilityHidden(true)
            Text(file.name).font(Letters.small).lineLimit(1).truncationMode(.middle)
            Button("Remove \(file.name)", systemImage: "xmark.circle.fill") { model.remove(file) }
              .labelStyle(.iconOnly).buttonStyle(.plain).foregroundStyle(Tint.text2)
              .frame(minWidth: Space.xl, minHeight: Size.touch - Space.s)
          }
          .padding(.leading, Space.m)
          .background(Tint.fillSoft, in: .capsule)
          .frame(maxWidth: Size.tableColumn)
        }
      }
    }
    .scrollIndicators(.hidden)
    .padding(.top, Space.m)
  }

  private var newThread: some View {
    Button {
      Task { if let new = await model.askInNewThread() { openThread(new) } }
    } label: {
      Banner(Text("Ask in a new thread"), symbol: "plus.bubble").contentShape(.capsule)
    }
    .buttonStyle(RowStyle())
    .frame(maxWidth: .infinity)
    .accessibilityIdentifier("composer.new_thread")
  }

  /// The task that the next words change, with a way out.
  private func subject(_ title: String) -> some View {
    HStack(spacing: Space.xs) {
      Text(TaskWords.changes(title)).font(Letters.second.medium).foregroundStyle(Tint.ink)
        .lineLimit(1)
        .accessibilityIdentifier("composer.about")
      Button("Leave it as it is", systemImage: "xmark.circle.fill") { model.dropAbout() }
        .labelStyle(.iconOnly).buttonStyle(.plain).foregroundStyle(Tint.text2)
        .frame(minWidth: Size.target, minHeight: Size.target)
        .accessibilityIdentifier("composer.about.drop")
    }
    .padding(.leading, Space.m).padding(.trailing, Space.xs)
    .floating(.pill)
  }

  private func offer(_ other: UnsentText) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text("You also wrote this on another device").font(Letters.small).foregroundStyle(Tint.text2)
      Text(Composition.offered(other)).font(Letters.second).lineLimit(3)
      HStack(spacing: Space.s) {
        WordButton("Use this", .ink, id: "composer.other.use") { model.settle(useOther: true) }
        WordButton("Keep mine", id: "composer.other.keep") {
          model.settle(useOther: false)
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(Space.m)
    .ground(.card)
  }

  // MARK: Acting

  private func send() {
    guard model.canSend else { return }
    sent += 1
    didSend()
    Task { await model.send() }
  }

  private func take(_ item: PhotosPickerItem) async {
    guard let data = try? await item.loadTransferable(type: Data.self) else {
      model.problem = "This photo cannot be read."
      return
    }
    let type = item.supportedContentTypes.first ?? .jpeg
    await model.attach(
      data, name: "Photo.\(type.preferredFilenameExtension ?? "jpg")",
      mediaType: type.preferredMIMEType ?? "image/jpeg")
  }

  private func take(_ url: URL) {
    let type = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType
    Task { await model.attach(contentsOf: url, mediaType: type ?? "application/octet-stream") }
  }
}
