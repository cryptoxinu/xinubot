/// How `xinu-docs` ends, as its status. It says nothing else: words of a program that opened a hostile file would be words
/// of that file.
public enum DocsEnd: Int32, Error, CaseIterable, Sendable {
  case done = 0
  /// Something that nobody has thought of.
  case broken = 1
  case usage = 2
  case notAFile = 10
  case password = 11
  case noSuchPage = 12
  case tooLarge = 13
  case language = 14
  case notPrinted = 15
  case diskFull = 16
}

/// What stands in the folder of a step beside its files: one byte for each page that is ready.
public let docsCount = ".done"
