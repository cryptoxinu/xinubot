import SwiftUI
import Testing

@testable import Look

/// The parts of the look beside the pictures of them in `Pictures`.
@MainActor @Suite struct PictureTests {
  /// The Mac grows by its own factor, which its window tests draw.
  nonisolated private static let sizes: [DynamicTypeSize] =
    Size.target == Size.touch ? [.large, .accessibility5] : [.large]

  private let poppy = BotFace(slug: "poppy", name: "Poppy", shape: .egg, colour: .tomato)
  private let mara = BotFace(slug: "mara", name: "Mara", shape: .spark, colour: .tangerine)
  private let ledger = BotFace(slug: "ledger", name: "Ledger", shape: .hex, colour: .leaf)

  private func expectAlike(_ problems: [String]) {
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }

  @Test func everyShapeInEveryColour() {
    let sheet = Grid(horizontalSpacing: 6, verticalSpacing: 6) {
      ForEach(AvatarColour.allCases, id: \.self) { colour in
        GridRow {
          ForEach(AvatarShape.allCases, id: \.self) { shape in
            Avatar(BotFace(slug: "a", name: "A", shape: shape, colour: colour), size: 28)
          }
        }
      }
    }
    expectAlike(LookPicture.check(sheet.padding(8), "avatars", width: nil))
  }

  @Test func everyPose() {
    let sheet = Grid(horizontalSpacing: 14, verticalSpacing: 14) {
      ForEach([AvatarShape.egg, .spark, .bloom, .tent], id: \.self) { shape in
        GridRow {
          ForEach(AvatarState.allCases, id: \.self) { state in
            Avatar(
              BotFace(slug: "a", name: "A", shape: shape, colour: .sky), state: state, size: 72)
          }
        }
      }
    }
    expectAlike(LookPicture.check(sheet.padding(14), "poses", width: nil))
  }

  /// No real picture: a drawn head before a wall, bright and dark, which every ground must hold.
  private func portrait(_ wall: Color, _ skin: Color) throws -> Image {
    let head = ZStack {
      wall
      Circle().fill(skin).frame(width: 110, height: 110).offset(y: -14)
      Ellipse().fill(skin).frame(width: 190, height: 130).offset(y: 112)
    }
    .frame(width: 256, height: 256).clipped()
    return Image(decorative: try #require(ImageRenderer(content: head).cgImage), scale: 1)
  }

  @Test func everyPoseOfAPicture() throws {
    let bright = try portrait(.white, Color(white: 0.8))
    let dark = try portrait(Color(white: 0.07), Color(white: 0.35))
    let sheet = Grid(horizontalSpacing: 14, verticalSpacing: 14) {
      ForEach([CGFloat(28), 48, 72], id: \.self) { size in
        ForEach([AvatarColour.tomato, .lime, .ink], id: \.self) { colour in
          GridRow {
            ForEach(AvatarState.allCases, id: \.self) { state in
              AvatarFigure(
                BotFace(slug: "a", name: "A", shape: .egg, colour: colour), state: state,
                picture: colour == .lime ? dark : bright
              )
              .frame(width: size, height: size)
            }
          }
        }
      }
    }
    expectAlike(LookPicture.check(sheet.padding(14), "picture-poses", width: nil))
  }

  @Test func everySize() {
    let row = HStack(spacing: 12) {
      ForEach([20, 28, 48, 72, 96], id: \.self) { size in Avatar(poppy, size: CGFloat(size)) }
    }
    expectAlike(LookPicture.check(row.padding(12), "sizes", width: nil))
  }

  @Test(arguments: Self.sizes) func buttons(size: DynamicTypeSize) {
    let page = VStack(alignment: .leading, spacing: 12) {
      Pill("Send", id: "a") {}
      Pill("Edit", .pale, id: "b") {}
      Pill("Stop", .danger, size: .small, id: "c") {}
      Pill("Sign in with Face ID", symbol: "faceid", size: .large, id: "d") {}
      WordButton("Not now", id: "e") {}
      HStack {
        RoundButton("Back", "chevron.left", id: "f") {}
        RoundButton("Close", "xmark", place: .flat, id: "g") {}
        NamePill(mara, state: .working, line: "Comparing 3 shops", id: "h") {}
      }
      NamePill(poppy, title: "Trip to Utrecht", state: .idle, id: "k") {}
      ButtonRow(spacing: 24) {
        QuietAction(.undo, id: "l") {}
        QuietAction(.stop, id: "m") {}
        QuietAction(to: Text(verbatim: "All 14 rows"), id: "n") {}
      }
      ThreePills(["Always", "Ask me", "Never"], picked: 1, id: "i") { _ in }
      NeedPill(count: 3, bots: [poppy, mara, ledger], id: "j") {}
    }
    expectAlike(
      LookPicture.check(
        page.padding(20), "buttons-\(size == .large ? "usual" : "largest")", size: size))
  }

  @Test(arguments: Self.sizes) func rows(size: DynamicTypeSize) {
    let page = VStack(alignment: .leading, spacing: 0) {
      GroupLabel("Logins", note: "Bots may use")
      ListRow(Text(verbatim: "Northbank"), line: Text(verbatim: "customer 7700…")) {
        VaultFace(.letter("N", 0x1F4FA8))
      } end: {
        Text(verbatim: "Ask me")
      }
      ListRow(Text(verbatim: "Visa"), line: Text(verbatim: "ending 1111")) {
        VaultFace(.card)
      } end: {
        Text(verbatim: "Always")
      }
      HStack {
        VaultFace(.paper)
        VaultFace(.code)
        VaultFace(.form)
        FileTile(name: "invoice.pdf", mime: "application/pdf")
        SiteIcon("shop.example")
        Tile("envelope")
        Tag("Best")
      }
      StepRow(Text(verbatim: "Opened the shop"), .done, bot: poppy)
      StepRow(Text(verbatim: "Reading the prices"), .now, bot: poppy)
      StepRow(Text(verbatim: "Telling you"), .toCome, bot: poppy)
      PlaceRow("Northern Market", words: Text(verbatim: "Sign in"), mark: .needsOwner, bot: poppy)
      ComparisonRow(
        option: "Night train", source: "rail.example", total: "84 EUR", onTop: "+ 6 seat",
        isPick: true)
      FactRow(Text(verbatim: "Card")) { Text(verbatim: "Visa ending 1111") }
      ProgressBar(0.6)
    }
    expectAlike(
      LookPicture.check(
        page.padding(20), "rows-\(size == .large ? "usual" : "largest")", size: size))
  }

  @Test(arguments: Self.sizes) func talk(size: DynamicTypeSize) {
    let page = VStack(alignment: .leading, spacing: 12) {
      TalkSide(isOwner: true) { Bubble("Can you find a quiet train to Utrecht?", from: .owner) }
      TalkSide(isOwner: false) { Bubble("Yes. Two of them leave before nine.", from: .bot) }
      ProgressLine(poppy, state: .working, words: "Reading the timetable")
      EventLine(Text(verbatim: "Poppy may now read your calendar"), symbol: "calendar")
      FootLine(Text(verbatim: "Not sent"), isDanger: true) { FootButton("Send again", id: "a") {} }
    }
    expectAlike(
      LookPicture.check(
        page.padding(12), "talk-\(size == .large ? "usual" : "largest")", size: size))
  }
}

/// What a run lays down to be looked at. The result of the check is the same with it and without it.
@MainActor @Suite struct ShelfTests {
  /// The names of what is laid down, by state, for a view beside a folder of pictures.
  private func laid(_ colour: Color, in home: URL, takesAll: Bool = false) throws -> (
    problems: [String], files: [String]
  ) {
    let shelf = LookPicture.Shelf(
      folder: home.appending(path: UUID().uuidString), takesAll: takesAll)
    let test = home.appending(path: "Tests/Some.swift").path
    let view = colour.frame(width: 40, height: 40)
    let problems = LookPicture.check(
      view, "square", width: nil, size: .large, beside: test, shelf: shelf)
    let without = LookPicture.check(
      view, "square", width: nil, size: .large, beside: test, shelf: nil)
    #expect(problems == without)
    var files: [String] = []
    for state in ["missing", "differs", "alike"] {
      let folder = shelf.folder.appending(path: state)
        .appending(path: String(home.path.dropFirst()))
        .appending(path: "Tests/Pictures/\(Size.target == Size.touch ? "phone" : "mac")")
      guard FileManager.default.fileExists(atPath: folder.path) else { continue }
      let names = try FileManager.default.contentsOfDirectory(atPath: folder.path).sorted()
      files += names.map { "\(state)/\($0)" }
    }
    return (problems, files)
  }

  @Test func whatIsMissingOrDiffersIsLaidDownAndStaysRed() throws {
    let home = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: home) }
    let first = try laid(.red, in: home)
    #expect(first.problems.count == 2)
    #expect(first.files == ["missing/square-dark.png", "missing/square-light.png"])

    // What was laid down becomes the reference, as it does when somebody has looked at it.
    let shelves = try FileManager.default.contentsOfDirectory(atPath: home.path)
    let shelf = try #require(shelves.first)
    let tests = "missing/\(home.path.dropFirst())/Tests"
    try FileManager.default.moveItem(
      at: home.appending(path: shelf).appending(path: tests), to: home.appending(path: "Tests"))
    let same = try laid(.red, in: home)
    #expect(same.problems.isEmpty && same.files.isEmpty)
    let all = try laid(.red, in: home, takesAll: true)
    #expect(all.problems.isEmpty)
    #expect(all.files == ["alike/square-dark.png", "alike/square-light.png"])
    let other = try laid(.blue, in: home)
    #expect(other.problems.count == 2)
    #expect(other.files == ["differs/square-dark.png", "differs/square-light.png"])
  }
}

@MainActor @Suite struct WholePictureTests {
  private func picture(_ view: some View) -> CGImage? {
    let renderer = ImageRenderer(content: view)
    renderer.scale = 1
    return renderer.whole
  }

  /// The system would give the red one again.
  @Test func anEmptyPictureIsNone() {
    #expect(picture(Color.red.frame(width: 40, height: 40)) != nil)
    #expect(picture(Color.clear.frame(width: 40, height: 40)) == nil)
  }

  /// The system gives an empty picture for it and says nothing. The colours show that every part is in its place.
  @Test func whatIsVeryLongIsDrawnInFull() throws {
    let colours: [Color] = [.red, .green, .blue, .yellow, .black]
    let image = try #require(
      picture(
        VStack(spacing: 0) {
          ForEach(colours, id: \.self) { $0.frame(width: 40, height: 5_000) }
        }))
    #expect(image.width == 40 && image.height == 25_000)
    let bytes = try #require(image.dataProvider?.data as Data?)
    func pixel(_ y: Int) -> [UInt8] {
      Array(bytes[(y * image.bytesPerRow)..<(y * image.bytesPerRow + 4)])
    }
    for part in 0..<5 {
      let middle = pixel(part * 5_000 + 2_500)
      #expect(pixel(part * 5_000 + 10) == middle && pixel(part * 5_000 + 4_990) == middle)
      #expect(middle[3] == 255 && (part == 0 || middle != pixel(part * 5_000 - 10)))
    }
  }

  /// On a screen with one pixel to a point, wherever the line comes to lie.
  @Test(arguments: [0, 0.5]) func aHairlineIsThereOnAPlainScreen(offset: CGFloat) throws {
    let line = Hairline().frame(width: 8).padding(.top, 4 + offset).padding(.bottom, 4 - offset)
    let image = try #require(
      picture(
        line.background(Color.white).environment(\.colorScheme, .light)
          .environment(\.displayScale, 1)))
    let bytes = try #require(image.dataProvider?.data as Data?)
    // All that is darker than the ground, from top to bottom.
    let ink = (0..<image.height).reduce(0) { $0 + 255 - Int(bytes[$1 * image.bytesPerRow + 16]) }
    #expect(ink > 20, "a whole line of the tint is 27 darker than white")
  }

  /// A page has no ground of its own, so a part of it can be bare and is drawn all the same.
  @Test(arguments: [2_000.4, 4_099.8, 5_000]) func aLongPageWithABareEndIsLookedAt(height: CGFloat)
  {
    let page = Text(verbatim: "Sage").frame(height: height, alignment: .top)
    #expect(AddedHyphens.look(at: page).texts == 1)
  }

  @Test func aMailAddressHasPlacesForANewLine() {
    let marked = { (words: String) in
      String(AddressBreaks.marked(AttributedString(words)).characters)
        .replacing("\u{200B}", with: "|")
    }
    #expect(marked("sam.smith@acc.example") == "sam|.smith@|acc|.example")
    #expect(
      marked("Google,  sam@acc.example. Look at 3.5 or @sam.smith")
        == "Google,  sam@|acc|.example. Look at 3.5 or @sam.smith")
    #expect(marked("") == "")
  }

  @Test func theNameOfASiteHasPlacesForANewLine() {
    let marked = { (words: String) in
      String(AddressBreaks.marked(AttributedString(words)).characters)
        .replacing("\u{200B}", with: "|")
    }
    #expect(marked("Look at (acc.example).") == "Look at (acc|.example).")
    #expect(
      marked("https://time-table.example/day/2") == "https://|time-|table|.example/|day/|2")
    for words in ["3.5 or 1.2.10", "e.g. this", "and/or", "well-known", "Wait...", "12.30h/a"] {
      #expect(marked(words) == words)
    }
  }

  /// A letter that was marked as a false one stays marked, and none beside it is.
  @Test func anAddressKeepsTheLookOfItsParts() throws {
    var words = AttributedString("sam@") + AttributedString("àcc") + AttributedString(".example")
    let odd = try #require(words.range(of: "àcc"))
    words[odd].underlineStyle = .single
    let marked = AddressBreaks.marked(words)
    #expect(String(marked.characters) == "sam@\u{200B}àcc\u{200B}.example")
    let lined = marked.runs.filter { $0.underlineStyle == .single }
      .map { String(marked[$0.range].characters) }.joined()
    #expect(lined.replacing("\u{200B}", with: "") == "àcc")
  }

  /// Every part fits in a line here, so no line may begin inside one. Only the phone draws larger letters.
  @Test(arguments: [DynamicTypeSize.large, .accessibility5])
  func aMailAddressBreaksBetweenItsParts(size: DynamicTypeSize) {
    let address = "conversation.partner@reservations.example"
    let letters = Array(AddressBreaks.marked(AttributedString(address)).characters)
    let areLarge = size != .large && Size.target == Size.touch
    let starts = AddedHyphens.starts(
      of: Text(address: address).font(Letters.message), width: areLarge ? 393 : 130, size: size)
    #expect(starts.count > 1, "it stands in one line, and nothing was looked at")
    for start in starts.dropFirst() {
      #expect(
        letters[start] == AddressBreaks.mark || letters[start - 1] == AddressBreaks.mark,
        "a line begins with \(String(letters[start...]))")
    }
  }
}
