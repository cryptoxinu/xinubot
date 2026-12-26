import Foundation
import Testing
import XinuCompat
import XinuPlatform

@Test func noPictureFromOtherBytes() async {
  #expect(await Compat.picture(Data("not a picture".utf8), longest: 100) == nil)
}

/// "“Xinu Bot” is trying to send a mail: …"
@Test func theLineOfTheSystemGoesOnInSmallLetters() {
  #expect(SystemPrompt.afterName("Send a mail: Ana") == "send a mail: Ana")
  #expect(SystemPrompt.afterName("") == "")
}

@Test func symbolsAreChecked() {
  #expect(Compat.symbolExists("sparkles"))
  #expect(!Compat.symbolExists("no.such.symbol"))
}

@Test func memoryVaultKeepsNothingOnDisk() {
  #expect(!MemoryVault().persistent)
  #expect(MemoryVault().open("one").folder == nil)
}
