import Foundation
import Testing
import XinuCompat
import XinuPlatform

#if os(macOS)
  import AppKit
#endif

@Test func noPictureFromOtherBytes() async {
  #expect(await Compat.picture(Data("not a picture".utf8), longest: 100) == nil)
}

/// "“Xinu Bot” is trying to send a mail: …"
@Test func theLineOfTheSystemGoesOnInSmallLetters() {
  #expect(SystemPrompt.afterName("Send a mail: Ana") == "send a mail: Ana")
  #expect(SystemPrompt.afterName("") == "")
}

@Test func aShareHasNoSpaceBeforeItsSign() {
  #expect(Percent.words(60) == "60%")
  #expect([0, 0.425, 1].map(Percent.words(part:)) == ["0%", "43%", "100%"])
}

@Test func symbolsAreChecked() {
  #expect(Compat.symbolExists("sparkles"))
  #expect(!Compat.symbolExists("no.such.symbol"))
}

@Test func memoryVaultKeepsNothingOnDisk() {
  #expect(!MemoryVault().persistent)
  #expect(MemoryVault().open("one").folder == nil)
}

#if os(macOS)
  /// `copy.expires`: a copied value goes by itself, and only that one.
  @MainActor @Test func aCopiedSecretEnds() async throws {
    let board = NSPasteboard(name: .init("bot.xinu.test.\(UUID().uuidString)"))
    defer { board.releaseGlobally() }
    let concealed = NSPasteboard.PasteboardType("org.nspasteboard.ConcealedType")

    Compat.copySecret("made-up value", for: .milliseconds(20), on: board)
    #expect(board.string(forType: .string) == "made-up value")
    #expect(board.types?.contains(concealed) == true)
    for _ in 0..<500 where board.string(forType: .string) != nil {
      try await Task.sleep(for: .milliseconds(10))
    }
    #expect(board.string(forType: .string) == nil)

    let clear = Compat.copySecret("made-up value", for: .seconds(3600), on: board)
    board.clearContents()
    board.setString("the owner's own words", forType: .string)
    clear()
    #expect(board.string(forType: .string) == "the owner's own words")
  }
#endif
