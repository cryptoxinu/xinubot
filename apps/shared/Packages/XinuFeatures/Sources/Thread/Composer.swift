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
      if let problem = model.problem {
        Text(problem).font(Letters.small).foregroundStyle(Tint.danger)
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
    .frame(maxWidth: Size.column + Space.xxl)
    .frame(maxWidth: .infinity)
    .photosPicker(
      isPresented: $picksPhotos, selection: $photos, maxSelectionCount: 10, matching: .images
    )
    .fileImporter(
      isPresented: $picksFiles, allowedContentTypes: [.item], allowsMultipleSelection: true
    ) { result in
      if case .success(let urls) = result { urls.forEach(take) }
    }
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
      RoundLabel("Add", "plus", place: .flat)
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
            Text("Message \(botName)").foregroundStyle(Tint.text2).allowsHitTesting(false)
              .accessibilityHidden(true)
              .lineLimit(1)
          }
        }
        .padding(.vertical, Space.m - Space.hair)
        action
      }
    }
    .padding(.leading, Space.l)
    .padding(.trailing, Space.xs)
    .floating(.field)
  }

  @ViewBuilder private var action: some View {
    let stops = model.canStop && !model.canSend
    Button {
      if stops { Task { await model.stop() } } else { send() }
    } label: {
      ComposerButton(stops ? .stop : .send, isReady: stops || model.canSend)
        .accessibilityLabel(stops ? "Stop" : "Send")
    }
    .buttonStyle(.plain)
    .dynamicTypeSize(...DynamicTypeSize.large)
    .disabled(stops ? model.isStopping : !model.canSend)
    .keyboardShortcut(stops ? KeyboardShortcut(".", modifiers: .command) : nil)
    .sensoryFeedback(.impact(weight: .light), trigger: model.canSend) { old, new in old && !new }
    .accessibilityIdentifier(stops ? "composer.stop" : "composer.send")
  }

  private var files: some View {
    ScrollView(.horizontal) {
      HStack(spacing: Space.s) {
        ForEach(model.attachments, id: \.blob) { file in
          HStack(spacing: Space.xs) {
            Image(systemName: ShownFile(file).symbol).foregroundStyle(Tint.ink)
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
      Label("Ask in a new thread", systemImage: "plus.bubble").font(Letters.small.semibold)
        .padding(.horizontal, Space.m).frame(minHeight: Size.touch - Space.s)
    }
    .buttonStyle(.plain).foregroundStyle(Tint.ink)
    .floating(.pill)
    .accessibilityIdentifier("composer.new_thread")
  }

  private func offer(_ other: UnsentText) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text("You also wrote this on another device").font(Letters.small).foregroundStyle(Tint.text2)
      Text(other.text).font(Letters.second).lineLimit(3)
      HStack(spacing: Space.s) {
        QuietButton("Use this", .line, id: "composer.other.use") { model.settle(useOther: true) }
        QuietButton("Keep mine", .line, id: "composer.other.keep") {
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
    didSend()
    Task { await model.send() }
  }

  private func take(_ item: PhotosPickerItem) async {
    guard let data = try? await item.loadTransferable(type: Data.self) else {
      model.problem = "This photo cannot be read."
      return
    }
    let type = item.supportedContentTypes.first ?? .jpeg
    model.attach(
      data, name: "Photo.\(type.preferredFilenameExtension ?? "jpg")",
      mediaType: type.preferredMIMEType ?? "image/jpeg")
  }

  private func take(_ url: URL) {
    let isScoped = url.startAccessingSecurityScopedResource()
    defer { if isScoped { url.stopAccessingSecurityScopedResource() } }
    // The size is asked first, so that a huge file is never read.
    let size = (try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0
    guard size <= Workspace.largestFile else {
      model.problem = Words.problem(WorkspaceError.tooLarge)
      return
    }
    guard let data = try? Data(contentsOf: url) else {
      model.problem = "This file cannot be read."
      return
    }
    let type = UTType(filenameExtension: url.pathExtension)
    model.attach(
      data, name: url.lastPathComponent,
      mediaType: type?.preferredMIMEType ?? "application/octet-stream")
  }
}
