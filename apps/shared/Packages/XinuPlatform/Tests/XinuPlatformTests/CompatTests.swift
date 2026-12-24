import Foundation
import Testing
import XinuCompat
import XinuPlatform

@Test func noPictureFromOtherBytes() {
  #expect(Compat.image(Data("not a picture".utf8)) == nil)
}

@Test func symbolsAreChecked() {
  #expect(Compat.symbolExists("sparkles"))
  #expect(!Compat.symbolExists("no.such.symbol"))
}

@Test func memoryVaultKeepsNothingOnDisk() {
  #expect(!MemoryVault().persistent)
  #expect(MemoryVault().open("one").folder == nil)
}
