import CoreGraphics
import CoreText
import Foundation
import ImageIO
import Look
import SwiftUI
import Testing
import UniformTypeIdentifiers
import XinuCompat
import XinuProtocol

@testable import XinuFeatures

/// A Mac of its own inside another one, as GitHub lends them, has no part that the careful reader of pictures needs.
private let isVirtual: Bool = {
  var (is1, size): (Int32, Int) = (0, 4)
  return sysctlbyname("kern.hv_vmm_present", &is1, &size, nil, 0) == 0 && is1 != 0
}()

extension Trait where Self == ConditionTrait {
  /// For a test that has words read out of a picture.
  fileprivate static var readsPictures: Self {
    .disabled(
      if: isVirtual,
      "a virtual Mac cannot read them; runs by hand: the tests of XinuFeatures on a real Mac")
  }
}

/// L84a on the device: what stands on a photo is read here. The card and the passport are specimens of nobody.
@MainActor @Suite struct ScanTests {
  /// Lines on a light card, as a photo of it has them.
  private func photo(_ lines: [String], font name: String, size: CGFloat = 52) throws -> Data {
    let area = CGSize(width: 1_500, height: 940)
    let canvas = try #require(
      CGContext(
        data: nil, width: Int(area.width), height: Int(area.height), bitsPerComponent: 8,
        bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
    canvas.setFillColor(CGColor(red: 0.93, green: 0.94, blue: 0.96, alpha: 1))
    canvas.fill(CGRect(origin: .zero, size: area))
    let font = CTFontCreateWithName(name as CFString, size, nil)
    for (index, line) in lines.enumerated() {
      let text = NSAttributedString(
        string: line,
        attributes: [
          NSAttributedString.Key(kCTFontAttributeName as String): font,
          NSAttributedString.Key(kCTForegroundColorAttributeName as String): CGColor(
            red: 0.1, green: 0.1, blue: 0.15, alpha: 1),
        ])
      canvas.textPosition = CGPoint(x: 60, y: area.height - 160 - CGFloat(index) * size * 2.4)
      CTLineDraw(CTLineCreateWithAttributedString(text), canvas)
    }
    let image = try #require(canvas.makeImage())
    let data = NSMutableData()
    let file = try #require(
      CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil))
    CGImageDestinationAddImage(file, image, nil)
    #expect(CGImageDestinationFinalize(file))
    return data as Data
  }

  @Test(.readsPictures) func theFiguresOfACardAreRead() async throws {
    let data = try photo(
      ["FIRST EXAMPLE BANK", "4111 1111 1111 1111", "VALID THRU 12/31"], font: "Helvetica")
    let text = try await PhotoReader.text(in: data)
    #expect(text.filter(\.isNumber).contains("4111111111111111"))
    #expect(text.contains("12/31"))
    #expect(ScanStep.of(text) == .read(lines: 3))
  }

  @Test(.readsPictures) func theLinesForMachinesAreRead() async throws {
    let lines = [
      "P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<",
      "L898902C36UTO7408122F1204159ZE184226B<<<<<10",
    ]
    let text = try await PhotoReader.text(in: photo(lines, font: "Menlo", size: 46))
    // A reader takes an O for a 0 and the other way round. The Mac tells them apart by where they stand.
    let read = text.filter { !$0.isWhitespace }.replacing("O", with: "0")
    #expect(read.contains("P<UT0ERIKSS0N<<ANNA<MARIA"))
    #expect(read.contains("L898902C36UT07408122F1204159"))
  }

  /// Nothing is read out of these, so a virtual Mac can tell too.
  @Test func whatIsNoPictureSaysSo() async {
    await #expect(throws: PhotoReader.NoPicture.self) {
      try await PhotoReader.text(in: Data("no picture".utf8))
    }
  }

  @Test(.readsPictures) func aPictureWithoutWordsHasNothing() async throws {
    #expect(ScanStep.of(try await PhotoReader.text(in: photo([], font: "Helvetica"))) == .nothing)
  }

  /// The four parts of a number stand beside each other, whatever the order in which they were found.
  @Test func partsAtOneHeightAreOneLine() {
    func at(_ x: CGFloat, _ y: CGFloat) -> CGRect {
      CGRect(x: x, y: y, width: 0.1, height: 0.05)
    }
    let text = PhotoReader.rows([
      ("12/31", at(0.1, 0.2)), ("1111", at(0.3, 0.51)), ("4111", at(0.1, 0.5)),
      ("BANK", at(0.1, 0.8)),
    ])
    #expect(text == "BANK\n4111  1111\n12/31")
  }

  /// Off, a notice that names the sheet has no button, and nothing else leads there.
  @Test func nothingLeadsThereYet() throws {
    #expect(!VaultScan.isOn)
    let notice = NoticeCard(
      code: "picture_secret", text: "A picture you sent shows the number of a card.",
      actions: [.open, .ack],
      opens: NoticePlace(
        place: .vaultPhoto, values: ["blob": .string("ab"), "message": .string("msg_1")]))
    #expect(!NoticeModule.opensPage(notice))
  }

  /// A photo from a message has a name of its own kind, and one that is no picture is still a file.
  @Test func aPhotoOfAMessageGetsItsName() throws {
    #expect(!VaultFiles.isOn)
    let its = PhotoReader.original(try photo(["CARD"], font: "Helvetica"))
    #expect(its.name == "Photo.png" && its.type == "image/png")
    #expect(PhotoReader.original(Data("%PDF-1.7".utf8)).name == "Scan.pdf")
    #expect(PhotoReader.original(Data("else".utf8)).type == "application/octet-stream")
  }

  private func file(_ data: Data, _ type: UTType) -> PickedFile {
    PickedFile(data: data, name: "a", type: type)
  }

  /// What is shared or dropped: a text is read as it is, a longer one not in part, and other bytes not at all.
  @Test func aFileIsReadByWhatItIs() async throws {
    let code = "The code of the shed is 4711"
    #expect(try await HandedOver.words(of: file(Data(code.utf8), .plainText)) == code)
    let long = String(repeating: "a", count: PhotoReader.mostText + 1)
    #expect(try await HandedOver.words(of: file(Data(long.utf8), .plainText)).isEmpty)
    for data in [Data([0xFF, 0xD8, 1]), Data("a\0b".utf8)] {
      await #expect(throws: PhotoReader.NoPicture.self) {
        try await HandedOver.words(of: file(data, .data))
      }
    }
    // What calls itself a picture is taken for one, and no longer for a text.
    await #expect(throws: PhotoReader.NoPicture.self) {
      try await HandedOver.words(of: file(Data(code.utf8), .png))
    }
  }

  @Test(.readsPictures) func theWordsOfAPictureThatIsSharedAreRead() async throws {
    let card = try photo(["FIRST EXAMPLE BANK", "4111 1111 1111 1111"], font: "Helvetica")
    #expect(try await HandedOver.words(of: file(card, .png)).contains("1111"))
  }

  private func chip(_ kind: VaultKind) -> VaultChip {
    VaultChip(
      item: "itm_1", kind: kind, title: kind == .card ? "Visa" : "Note",
      hint: VaultHint(ending: kind == .card ? "1111" : nil))
  }

  @Test func whatWasReadIsNeverMoreSureThanItIs() {
    #expect(ScanView.sure(.card, true) == "The number passed its own check.")
    #expect(ScanView.sure(.card, false).contains("misread"))
    #expect(ScanView.sure(.note, false).contains("a note"))
  }

  nonisolated private static let sizes: [DynamicTypeSize] =
    Size.target == Size.touch ? [.large, .accessibility5] : [.large]

  private func expectAlike(
    _ name: String, _ size: DynamicTypeSize, _ step: ScanStep, hasPhoto: Bool = false,
    hasSwitch: Bool = false
  ) {
    let view = VStack(alignment: .leading, spacing: 0) {
      ScanView(
        step: step, takesOut: .constant(true), keepsPhoto: hasPhoto ? .constant(true) : nil)
      ScanFoot(step: step, hasPhoto: hasPhoto, save: {}, close: {})
    }
    .padding(Space.page)
    let problems = LookPicture.check(
      view, "vault-scan-\(name)-\(size == .large ? "usual" : "largest")", size: size,
      hasMenu: hasSwitch)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }

  @Test(arguments: Self.sizes) func pictures(size: DynamicTypeSize) {
    expectAlike("read", size, .read(lines: 4), hasSwitch: true)
    expectAlike("nothing", size, .nothing)
    expectAlike("read-photo", size, .read(lines: 4), hasPhoto: true, hasSwitch: true)
    expectAlike("nothing-photo", size, .nothing, hasPhoto: true, hasSwitch: true)
    expectAlike("kept", size, .kept(.here(chip(.card)), isChecked: true))
    expectAlike("note", size, .kept(.here(chip(.note)), isChecked: false))
    let shared = HandedOverView(
      kept: [chip(.card), chip(.note)].map { HandedOver.Kept(its: .here($0)) }
    )
    .padding(Space.page)
    let problems = LookPicture.check(
      shared, "vault-shared-\(size == .large ? "usual" : "largest")", size: size)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }
}
