import Look
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// Whether the app offers to read a photo into the vault (L84a). It goes with `VAULT_SCAN` of the Mac. On since
/// 2027-01-01 by the owner's decision. Still owed: printed specimens were read on a real iPhone, and the pictures of these
/// screens were looked at.
public enum VaultScan {
  public static let isOn = true
}

/// A photo that lies in a message of the owner: read here, kept in the vault, and out of the talk if they want that.
public enum VaultPhoto: Surface {
  public static let id = "vault.photo"

  static func route(_ blob: Sha256, in message: MessageId) -> SurfaceRoute {
    SurfaceRoute(surface: id, parameters: ["blob": blob, "message": message])
  }

  public static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> some View
  {
    PhotoSheet(
      photo: parameters["blob"].flatMap { blob in
        parameters["message"].map { PhotoSheet.Place(blob: blob, message: $0) }
      }, stage: context.stage)
  }
}

/// How far a photo is on its way into the vault.
enum ScanStep: Equatable {
  case reading
  case read(lines: Int)
  /// No words were found, or it is no picture.
  case nothing
  case kept(KeptNow, isChecked: Bool)

  static func of(_ text: String) -> Self {
    let lines = text.split(whereSeparator: \.isNewline)
      .filter { !$0.allSatisfy(\.isWhitespace) }.count
    return lines == 0 ? .nothing : .read(lines: lines)
  }
}

private struct PhotoSheet: View {
  struct Place: Equatable {
    let blob: Sha256
    let message: MessageId
  }
  let photo: Place?
  let stage: Stage
  @State private var step = ScanStep.reading
  /// Only for as long as this sheet is open.
  @State private var text = ""
  /// The photo itself, and whether it goes into the vault too.
  @State private var original: VaultOriginal?
  @State private var keepsPhoto = true
  @State private var takesOut = true
  @State private var isSaving = false
  @State private var problem: String?
  @Environment(VaultDesk.self) private var desk: VaultDesk?
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    FittedSheet(id: VaultPhoto.id) {
      ScanView(
        step: step, takesOut: $takesOut, keepsPhoto: original == nil ? nil : $keepsPhoto,
        problem: problem
      )
      .disabled(isSaving)
    } foot: { _ in
      ScanFoot(step: step, isSaving: isSaving, hasPhoto: original != nil, save: save) { dismiss() }
    }
    .task { await read() }
    .onChange(of: desk?.leaves) { dismiss() }
    .onDisappear { (text, original) = ("", nil) }
  }

  private func read() async {
    guard let photo else {
      step = .nothing
      return
    }
    do {
      let data = try await stage.host.blob(photo.blob)
      if VaultFiles.isOn { original = PhotoReader.original(data) }
      text = try await PhotoReader.text(in: data)
      step = .of(text)
    } catch is PhotoReader.NoPicture { step = .nothing } catch {
      (step, problem) = (.nothing, Words.problem(error))
    }
  }

  private func save() {
    guard let photo, let desk, !isSaving else { return }
    (isSaving, problem) = (true, nil)
    Task {
      defer { isSaving = false }
      do {
        let place = VaultGivenPhoto(messageId: photo.message, blob: photo.blob, takeOut: takesOut)
        let saved = try await desk.add(
          VaultGivenScan(text: text, photo: place),
          original: keepsPhoto || step == .nothing ? original : nil)
        (text, original) = ("", nil)
        step = .kept(KeptNow(saved), isChecked: saved.isChecked == true)
      } catch { problem = Words.problem(error) }
    }
  }
}

/// What the sheet says. It names no figure: what was read is shown by the vault, after the owner's face.
struct ScanView: View {
  let step: ScanStep
  /// Nil: the photo lies in no message.
  var takesOut: Binding<Bool>?
  /// Nil: only what was read can be kept.
  var keepsPhoto: Binding<Bool>?
  var problem: String?
  /// What was handed over: a photo, or a file that was dropped here.
  var thing = "photo"

  static let device = Compat.isPhone ? "iPhone" : "Mac"

  var body: some View {
    VStack(alignment: .leading, spacing: Space.l) {
      CardHead(Text(verbatim: title), line: Text(verbatim: line))
      switch step {
      case .read:
        if let keepsPhoto {
          Toggle(isOn: keepsPhoto) {
            VStack(alignment: .leading, spacing: Space.hair) {
              Text(verbatim: "Keep the \(thing) too").font(Letters.message).foregroundStyle(
                Tint.ink)
              Text("It is locked on this \(Self.device) and lies in the vault with the rest.")
                .font(Letters.small).foregroundStyle(Tint.text2)
            }
          }
          .accessibilityIdentifier("scan.keeps_photo")
        }
        takeOut
      // The photo alone can be kept, so where it is now is asked for then too.
      case .nothing where keepsPhoto != nil: takeOut
      case .kept(let its, let isChecked):
        kept(its, isChecked)
      case .reading, .nothing: EmptyView()
      }
      if let problem {
        Text(verbatim: problem).font(Letters.small).foregroundStyle(Tint.danger)
          .accessibilityIdentifier("scan.problem")
      }
    }
  }

  @ViewBuilder private var takeOut: some View {
    if let takesOut {
      Toggle(isOn: takesOut) {
        VStack(alignment: .leading, spacing: Space.hair) {
          Text("Take the photo out of the conversation").font(Letters.message)
            .foregroundStyle(Tint.ink)
          Text(
            takesOut.wrappedValue
              ? "It is erased on your Mac, and only the name of the item stays there."
              : "It stays where it is, for everybody who can open this conversation."
          )
          .font(Letters.small).foregroundStyle(Tint.text2)
        }
      }
      .accessibilityIdentifier("scan.take_out")
    }
  }

  private var title: String {
    switch step {
    case .reading: "Reading the \(thing)"
    case .read: "Put this into the vault?"
    case .nothing: "No words found"
    case .kept: "It is in your vault"
    }
  }

  private var line: String {
    switch step {
    case .reading: "This \(Self.device) reads it by itself. No AI model sees it."
    case .read(let lines):
      "This \(Self.device) read \(lines == 1 ? "one line" : "\(lines) lines"). "
        + "They go to your Mac, which sorts and locks them. No AI model sees them."
    case .nothing where thing != "photo":
      "Nothing in it could be read on this \(Self.device), or it is too long to be one thing."
    case .nothing:
      "Take the photo again with more light and the whole card in it, or type it in."
    case .kept: "Bots ask you each time until you choose something else."
    }
  }

  private func kept(_ its: KeptNow, _ isChecked: Bool) -> some View {
    VStack(alignment: .leading, spacing: Space.m) {
      KeptRow(its: its)
      if case .here(let chip) = its {
        Label {
          Text(verbatim: Self.sure(chip.kind, isChecked))
        } icon: {
          Image(systemName: isChecked ? "checkmark.circle" : "eye")
        }
        .font(Letters.small).foregroundStyle(Tint.text2)
        .accessibilityIdentifier("scan.checked")
      }
    }
  }

  static func sure(_ kind: VaultKind, _ isChecked: Bool) -> String {
    if isChecked { return "The number passed its own check." }
    return kind == .note
      ? "It was kept as a note with all its words. Look at it once in the vault."
      : "A photo can be misread. Look at it once in the vault."
  }
}

/// What has just gone into the vault, as far as this device may show it (R-691).
enum KeptNow: Equatable, Sendable {
  case here(VaultChip)
  /// Only another device can show it, or none can now.
  case away(isUnseen: Bool)

  init(_ saved: VaultAddAnswer) {
    self = saved.chip.map(Self.here) ?? .away(isUnseen: saved.unseen == true)
  }
}

/// It by its name, or where it can be seen.
struct KeptRow: View {
  let its: KeptNow

  var body: some View {
    switch its {
    case .here(let chip): row(chip)
    case .away(let isUnseen):
      Text(verbatim: isUnseen ? VaultWords.savedUnseen : VaultWords.savedElsewhere)
        .font(Letters.small).foregroundStyle(Tint.text2)
        .accessibilityIdentifier("vault.kept_away")
    }
  }

  private func row(_ chip: VaultChip) -> some View {
    HStack(spacing: Space.m) {
      VaultFace(VaultWords.face(chip.kind, chip.title), .small)
      VStack(alignment: .leading, spacing: Space.hair) {
        Text(verbatim: chip.title).exactly().font(Letters.message.medium)
          .foregroundStyle(Tint.ink)
        if let ending = chip.hint.ending {
          Text(verbatim: "ending \(ending)").font(Letters.second).foregroundStyle(Tint.text2)
        }
      }
    }
    .accessibilityElement(children: .combine)
  }
}

struct ScanFoot: View {
  let step: ScanStep
  var isSaving = false
  /// The photo can go into the vault although no word of it was read.
  var hasPhoto = false
  var thing = "photo"
  let save: () -> Void
  let close: () -> Void

  var body: some View {
    Group {
      switch step {
      case .reading: ProgressView().frame(maxWidth: .infinity)
      case .nothing where hasPhoto:
        VStack(spacing: Space.s) {
          Pill("Keep the \(thing) in the vault", size: .large, id: "scan.save", action: save)
          Pill("Cancel", .pale, size: .large, id: "scan.done", action: close)
        }
        .disabled(isSaving)
      case .read:
        Pill("Put into the vault", size: .large, id: "scan.save", action: save).disabled(isSaving)
      case .nothing, .kept:
        Pill("Done", size: .large, id: "scan.done", action: close)
      }
    }
    .padding(.top, Space.page)
  }
}

/// "From a photo" in "Add to the vault": the ways to a photo that this device has.
struct ScanSources: View {
  /// With what was picked.
  let pick: (PickedItem) -> Void
  @State private var picksPhoto = false
  @State private var picksFile = false
  @State private var photo: PhotosPickerItem?
  @State private var page: OpenPage?
  @Environment(\.attachmentSources) private var sources

  private struct OpenPage: Identifiable {
    let id: String
    let page: AttachmentSources.Page
  }

  var body: some View {
    Menu {
      if let scanner = sources.scanner {
        Button("Scan it", systemImage: "doc.viewfinder") {
          page = OpenPage(id: "scanner", page: scanner)
        }
      }
      if let camera = sources.camera {
        Button("Camera", systemImage: "camera") { page = OpenPage(id: "camera", page: camera) }
      }
      Button("Photos", systemImage: "photo") {
        guard let stand = sources.photos else {
          picksPhoto = true
          return
        }
        Task { if let first = await stand().first { pick(first) } }
      }
      Button("Files", systemImage: "paperclip") { picksFile = true }
    } label: {
      ListRow(Text("From a photo")) {
        VaultFace(.paper, .small)
      } end: {
        Image(systemName: "chevron.right").font(Letters.chevron).foregroundStyle(Tint.faint)
          .accessibilityHidden(true)
      }
    }
    .buttonStyle(RowStyle()).accessibilityIdentifier("vault.kind.photo")
    .photosPicker(isPresented: $picksPhoto, selection: $photo, matching: .images)
    .fileImporter(isPresented: $picksFile, allowedContentTypes: [.image, .pdf]) { result in
      if case .success(let url) = result { pick(PickedItem(url: url)) }
    }
    .onChange(of: photo) { _, picked in
      guard let picked else { return }
      photo = nil
      pick(PickedItem(picked))
    }
    .cover(item: $page) { open in
      open.page.view { items in
        page = nil
        if let first = items.first { pick(first) }
      }
    }
  }
}

/// A photo that lies in no message. It is read from memory and never stored.
struct ScanPage: View {
  let photo: PickedItem
  let save: (VaultGivenScan, VaultOriginal?) async throws -> VaultAddAnswer
  let close: () -> Void
  @State private var step = ScanStep.reading
  @State private var text = ""
  @State private var original: VaultOriginal?
  @State private var keepsPhoto = true
  @State private var space: Slug = VaultAddView.spaces[0]
  @State private var isSaving = false
  @State private var problem: String?
  @State private var thing = "photo"

  var body: some View {
    VStack(alignment: .leading, spacing: Space.l) {
      ScanView(
        step: step, keepsPhoto: original == nil ? nil : $keepsPhoto, problem: problem, thing: thing)
      if asksWhere {
        Picker("Space", selection: $space) {
          ForEach(VaultAddView.spaces, id: \.self) { Text(verbatim: Words.space($0)).tag($0) }
        }
        .pickerStyle(.segmented).accessibilityIdentifier("scan.space")
      }
      ScanFoot(
        step: step, isSaving: isSaving, hasPhoto: original != nil, thing: thing, save: keep,
        close: close)
    }
    .padding(.horizontal, Space.page).padding(.top, Space.l)
    .frame(maxWidth: Size.column)
    .task {
      do {
        let file = try await photo.load()
        if !file.type.conforms(to: .image) { thing = "file" }
        if VaultFiles.isOn { original = HandedOver.original(file) }
        text = try await HandedOver.words(of: file)
        step = .of(text)
      } catch is PhotoReader.NoPicture { step = .nothing } catch {
        (step, problem) = (.nothing, Words.problem(error))
      }
    }
    .onDisappear { (text, original) = ("", nil) }
  }

  private var asksWhere: Bool {
    switch step {
    case .read: true
    case .nothing: original != nil
    case .reading, .kept: false
    }
  }

  private func keep() {
    guard !isSaving else { return }
    (isSaving, problem) = (true, nil)
    Task {
      defer { isSaving = false }
      do {
        let saved = try await save(
          VaultGivenScan(text: text, space: space),
          keepsPhoto || step == .nothing ? original : nil)
        (text, original) = ("", nil)
        step = .kept(KeptNow(saved), isChecked: saved.isChecked == true)
      } catch { problem = Words.problem(error) }
    }
  }
}
