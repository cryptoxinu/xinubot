#if DEBUG
  import Foundation

  /// Looks for sound in every file that this app may write, whatever the file is called. For tests alone.
  public enum SoundFiles {
    public struct Found: Equatable, Sendable {
      public var sounds: [String] = []
      /// How many files there were at all. With none to look at nothing is proven.
      public var looked = 0
    }

    /// The whole container. Where the system gives the app none, its own folders and the one for passing files.
    static var places: [URL] {
      let home = URL(filePath: NSHomeDirectory())
      let environment = ProcessInfo.processInfo.environment
      let hasContainer =
        environment["SIMULATOR_UDID"] != nil || environment["APP_SANDBOX_CONTAINER_ID"] != nil
      if hasContainer { return [home] }
      let own = Bundle.main.bundleIdentifier ?? ProcessInfo.processInfo.processName
      return [.temporaryDirectory, .applicationSupportDirectory.appending(path: own)]
        + [URL.cachesDirectory.appending(path: own)]
    }

    @concurrent public static func look() async -> Found { look(in: places) }

    static func look(in places: [URL]) -> Found {
      var found = Found()
      for place in places {
        let all = FileManager.default.enumerator(
          at: place, includingPropertiesForKeys: [.isRegularFileKey])
        while let file = all?.nextObject() as? URL {
          guard (try? file.resourceValues(forKeys: [.isRegularFileKey]))?.isRegularFile == true
          else { continue }
          found.looked += 1
          if isSound(file) { found.sounds.append(file.lastPathComponent) }
        }
      }
      return found
    }

    private static let endings: Set<String> = [
      "wav", "wave", "caf", "aif", "aiff", "aifc", "m4a", "m4b", "mp3", "aac", "flac", "ogg",
      "opus", "amr", "au", "snd", "pcm", "raw",
    ]

    static func isSound(_ file: URL) -> Bool {
      if endings.contains(file.pathExtension.lowercased()) { return true }
      guard let handle = try? FileHandle(forReadingFrom: file) else { return false }
      defer { try? handle.close() }
      return isSound((try? handle.read(upToCount: 12)) ?? Data())
    }

    /// By the first letters, as every program that plays it does.
    static func isSound(_ head: Data) -> Bool {
      func has(_ letters: String, at start: Int) -> Bool {
        head.dropFirst(start).starts(with: Data(letters.utf8))
      }
      return (has("RIFF", at: 0) && has("WAVE", at: 8))
        || (has("FORM", at: 0) && has("AIF", at: 8))
        || (has("ftyp", at: 4) && (has("M4A", at: 8) || has("M4B", at: 8)))
        || ["caff", "ID3", "fLaC", "OggS", "#!AMR", ".snd"].contains { has($0, at: 0) }
    }
  }
#endif
