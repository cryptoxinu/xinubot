import Testing

@testable import Look

@MainActor @Suite struct ChoiceKeyTests {
  @Test func aLetterPicksTheRowThatShowsIt() {
    for index in 0..<26 {
      let key = Character(ChoiceRow.key(index))
      #expect(ChoiceRow.index(of: key) == index)
      #expect(ChoiceRow.index(of: Character(key.lowercased())) == index)
    }
    for other: Character in ["1", " ", "é", "ß", "я"] { #expect(ChoiceRow.index(of: other) == nil) }
  }
}
