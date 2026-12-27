import Foundation

/// The words that lock the owner's copy of the vault. Whoever finds that file can guess as fast and as long as they like,
/// so the app offers words that nobody chose, and refuses what stands on every list of guesses.
enum Passphrase {
  /// Seven of 256 words are 56 bits, and each guess costs the work of the file.
  private static let offered = 7
  /// So many signs that do not follow from the one before, and so many where there are no words and no other signs.
  private static let (enough, enoughLetters) = (10, 20)
  private static let enoughWords = 4

  /// `randomElement` takes them from the random numbers of the system, which are made for keys.
  static func offer() -> String {
    (0..<offered).compactMap { _ in words.randomElement() }.joined(separator: " ")
  }

  static func isEasy(_ typed: String) -> Bool {
    let plain = typed.folding(
      options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive], locale: nil)
    let signs = plain.filter { !$0.isWhitespace }
    if isRepeated(Array(signs)) { return true }
    let own = Set(plain.split { !$0.isLetter }.map(String.init)).subtracting(common)
    if own.count >= enoughWords, own.reduce(0, { $0 + unexpected($1) }) >= enough { return false }
    return unexpected(signs) < (signs.allSatisfy(\.isLetter) ? enoughLetters : enough)
  }

  /// "abcabcab": one part over and over, the last time perhaps cut off.
  private static func isRepeated(_ signs: [Character]) -> Bool {
    guard signs.count > 1 else { return true }
    return (1...signs.count / 2).contains { part in
      signs.indices.dropFirst(part).allSatisfy { signs[$0] == signs[$0 - part] }
    }
  }

  /// How many signs are neither part of a word that everybody takes nor the next one of a row, as in "1234" and "qwer".
  private static func unexpected(_ text: String) -> Int {
    let signs = Array(text)
    let known = partsOfCommon(signs)
    var count = 0
    var before: Character?
    for (place, sign) in signs.enumerated() {
      if known.contains(place) {
        before = nil
        continue
      }
      if !(before.map { follows($0, sign) } ?? false) { count += 1 }
      before = sign
    }
    return count
  }

  private static func partsOfCommon(_ signs: [Character]) -> Set<Int> {
    // "P@ssw0rd" is no better than the word.
    let read = signs.map { inPlaceOf[$0] ?? $0 }
    var places: Set<Int> = []
    for word in common.map({ Array($0) }) where word.count <= read.count {
      for start in 0...(read.count - word.count)
      where read[start..<(start + word.count)].elementsEqual(word) {
        places.formUnion(start..<(start + word.count))
      }
    }
    return places
  }

  private static func follows(_ one: Character, _ next: Character) -> Bool {
    one == next
      || rows.contains { $0.contains("\(one)\(next)") || $0.contains("\(next)\(one)") }
  }

  private static let rows = [
    "abcdefghijklmnopqrstuvwxyz", "01234567890", "qwertyuiop", "asdfghjkl", "zxcvbnm",
  ]
  private static let inPlaceOf: [Character: Character] = [
    "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", "$": "s", "!": "i",
  ]

  private static let common = Set(
    """
    password passwort letmein welcome iloveyou admin login secret dragon monkey football
    baseball sunshine princess master hello vault xinu shadow superman batman trustno
    freedom whatever access starwars michael jordan qazwsx correct horse battery staple one
    two three five six seven eight nine ten
    """.split(whereSeparator: \.isWhitespace).map(String.init))

  static let words = """
    acorn actor alarm album almond amber anchor ankle apple apron arrow atlas autumn bacon
    badge badger bagel bakery balcony ballet bamboo banjo barley barrel basil basket beacon
    beaver beetle berry bishop bison blanket blossom bonfire bottle bracket breeze brick
    bridge bronze bucket buffalo butter button cabin cactus camel candle canoe canvas carbon
    carpet castle cedar cellar cement cherry chimney cinema circus clay clover cobalt cobra
    coconut comet compass copper coral cotton cousin coyote cradle crater cricket crystal
    curtain cymbal daisy dancer desert diary dinner dolphin donkey drawer duck dust eagle
    easel echo elbow engine envoy fabric falcon feather fender ferry fiddle finch flute
    forest fossil fox galaxy garlic gazelle geyser ginger glacier glove gondola goose gopher
    granite grape gravel guitar hammer hamster harbor harvest hazel heather helmet heron
    hockey honey hunter iceberg igloo indigo island ivory jacket jaguar jasmine jelly jigsaw
    jungle kayak kettle kitten koala ladder lagoon lantern lemon leopard lettuce lilac linen
    lizard lobster locket lotus magnet mango maple marble meadow melon meteor mirror mitten
    moose mosaic muffin mule nectar needle nickel noodle nutmeg oasis oboe ocean olive onion
    orbit orchid otter oyster paddle palace panda paper parrot peanut pebble pelican pepper
    piano pickle pigeon pillow pirate planet plum pocket polka poplar potato pretzel puddle
    puzzle quartz quilt rabbit raccoon radish raven ribbon river rocket rooster ruby saddle
    saffron salmon sandal saturn scarf shovel silver sparrow spider spoon squid sugar tablet
    teapot temple thimble tiger timber tomato trumpet tulip tunnel turnip turtle valley
    velvet violin walnut walrus willow window winter wizard yogurt zebra zipper
    """.split(whereSeparator: \.isWhitespace).map(String.init)
}
