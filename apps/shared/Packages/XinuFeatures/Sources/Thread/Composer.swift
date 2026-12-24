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
  let openThread: (ThreadId) -> Void
  let didSend: () -> Void
  @State private var isFocused = false
  @State private var picksPhotos = false
  @State private var picksFiles = false
  @State private var photos: [PhotosPickerItem] = []

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      if let other = model.other { offer(other) }
      TimelineView(.periodic(from: .now, by: 5)) { context in
        if model.offersNewThread(at: context.date) { newThread }
      }
      .fixedSize(horizontal: false, vertical: true)
      if let about = model.about { subject(about) }
      if let problem = model.problem {
        Text(problem).font(Letters.note).foregroundStyle(Tint.bad)
          .accessibilityIdentifier("composer.problem")
      }
      GlassEffectContainer(spacing: Space.s) {
        HStack(alignment: .bottom, spacing: Space.s) {
          add
          field
        }
      }
    }
    .padding(.horizontal, Space.m)
    .padding(.bottom, Space.s)
    .frame(maxWidth: Size.reading + Space.xxl)
    .frame(maxWidth: .infinity)
    .photosPicker(
      isPresented: $picksPhotos, selection: $photos, maxSelectionCount: 10, matching: .images
    )
    .fileImporter(
      isPresented: $picksFiles, allowedContentTypes: [.item], allowsMultipleSelection: true
    ) { result in
      if case .success(let urls) = result { urls.forEach(take) }
    }
    .onChange(of: model.calls, initial: true) { _, calls in if calls > 0 { isFocused = true } }
    .onChange(of: photos) { _, items in
      guard !items.isEmpty else { return }
      photos = []
      Task { for item in items { await take(item) } }
    }
  }

  // MARK: Parts

  private var add: some View {
    Menu {
      Button("Photo", systemImage: "photo") { picksPhotos = true }
      Button("File", systemImage: "doc") { picksFiles = true }
    } label: {
      IconLabel("Add", "plus", font: Letters.symbol)
    }
    .buttonStyle(.plain)
    .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    .floating(.button)
    .accessibilityIdentifier("composer.add")
  }

  private var field: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      if !model.attachments.isEmpty { files }
      HStack(alignment: .bottom, spacing: Space.xs) {
        EntryView(
          text: $model.text, isFocused: $isFocused, label: String(localized: "Message \(botName)"),
          onChange: model.edited, onSubmit: send
        )
        .overlay(alignment: .topLeading) {
          if model.text.isEmpty {
            Text("Message \(botName)").foregroundStyle(Tint.quiet).allowsHitTesting(false)
              .accessibilityHidden(true)
              .lineLimit(1)
          }
        }
        .padding(.vertical, Space.m - Space.hair)
        actions
      }
    }
    .padding(.leading, Space.l)
    .padding(.trailing, Space.xs)
    .floating(.field)
  }

  /// While a run goes on Stop is always there: alone, or beside Send as soon as there is something to send.
  private var actions: some View {
    HStack(spacing: Space.m) {
      if model.canStop {
        Button {
          Task { await model.stop() }
        } label: {
          SendLabel("Stop", stops: true, isReady: !model.isStopping)
        }
        .disabled(model.isStopping)
        .keyboardShortcut(".", modifiers: .command)
        .accessibilityIdentifier("composer.stop")
      }
      if model.offersSend {
        Button(action: send) { SendLabel("Send", isReady: model.canSend) }
          .disabled(!model.canSend)
          .accessibilityIdentifier("composer.send")
      }
    }
    .buttonStyle(.plain)
    .dynamicTypeSize(...DynamicTypeSize.large)
    .sensoryFeedback(.impact(weight: .light), trigger: model.canSend) { old, new in old && !new }
  }

  private var files: some View {
    ScrollView(.horizontal) {
      HStack(spacing: Space.s) {
        ForEach(model.attachments, id: \.blob) { file in
          HStack(spacing: Space.xs) {
            Image(systemName: ShownFile(file).symbol).foregroundStyle(Tint.accent)
              .accessibilityHidden(true)
            Text(file.name).font(Letters.note).lineLimit(1).truncationMode(.middle)
            Button("Remove \(file.name)", systemImage: "xmark.circle.fill") { model.remove(file) }
              .labelStyle(.iconOnly).buttonStyle(.plain).foregroundStyle(Tint.quiet)
              .frame(minWidth: Space.xl, minHeight: Size.touch - Space.s)
          }
          .padding(.leading, Space.m)
          .background(Tint.well, in: .capsule)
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
      Label("Ask in a new thread", systemImage: "plus.bubble").font(Letters.lineButton)
        .padding(.horizontal, Space.m).frame(minHeight: Size.touch - Space.s)
    }
    .buttonStyle(.plain).foregroundStyle(Tint.accent)
    .floating(.pill)
    .accessibilityIdentifier("composer.new_thread")
  }

  /// The task that the next words change, with a way out.
  private func subject(_ title: String) -> some View {
    HStack(spacing: Space.xs) {
      Text(TaskWords.changes(title)).font(Letters.lineButton).lineLimit(1)
        .accessibilityIdentifier("composer.about")
      Button("Leave it as it is", systemImage: "xmark.circle.fill") { model.dropAbout() }
        .labelStyle(.iconOnly).buttonStyle(.plain).foregroundStyle(Tint.quiet)
        .frame(minWidth: Space.xl, minHeight: Size.touch - Space.s)
        .accessibilityIdentifier("composer.about.drop")
    }
    .padding(.leading, Space.m).padding(.trailing, Space.xs)
    .floating(.pill)
  }

  private func offer(_ other: UnsentText) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text("You also wrote this on another device").font(Letters.note).foregroundStyle(Tint.quiet)
      Text(Composition.offered(other)).font(Letters.text).lineLimit(3)
      HStack(spacing: Space.s) {
        QuietButton("Use this", .line, id: "composer.other.use") { model.settle(useOther: true) }
        QuietButton("Keep mine", .line, id: "composer.other.keep") {
          model.settle(useOther: false)
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(Space.m)
    .ground(.block)
  }

  // MARK: Acting

  private func send() {
    guard model.canSend else { return }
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
