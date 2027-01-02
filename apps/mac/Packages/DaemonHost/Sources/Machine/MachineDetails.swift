import Foundation
import MacCore

/// Local facts for the owner. The daemon still decides whether there is room.
public struct MachineDetails: Sendable, Equatable {
  public let startFree: Int?
  public let volumeFree: Int?
  public let held: Int?
  public let copies: Int?
  public let running: GuestSize?
  public let damaged: Bool
  public let hasSetup: Bool
  /// The copy of before the code of others last ran there (L60c).
  public let hasRunCopy: Bool
  public let runCopyDate: Date?
  public let pending: Bool
  public let warning: String?
  public let interrupted: MakingStep?
  public let fault: MakingFault?
}

extension MachineKeeper {
  private struct Progress: Codable {
    let step: MakingStep
    let fault: MakingFault?
  }

  private static let progressFile = ".setup-progress"

  func remember(_ step: MakingStep, fault: MakingFault? = nil, in vm: URL) {
    do {
      try JSONEncoder().encode(Progress(step: step, fault: fault))
        .write(to: vm.appending(path: Self.progressFile), options: .atomic)
    } catch { warning = "The last setup step could not be saved." }
  }

  func forgetStep(in vm: URL) {
    do { try FileManager.default.removeItem(at: vm.appending(path: Self.progressFile)) } catch let
      error as CocoaError where error.code == .fileNoSuchFile
    { return } catch { warning = "The last setup step could not be cleared." }
  }

  public var details: MachineDetails {
    let place = parts.place()
    let files = place.guest?.files
    let volume = place.kind == .open ? place.disk : nil
    let held = files?.held
    let copies = held.flatMap { live in volume.flatMap(Disk.used).map { max(0, $0 - live) } }
    var previous: Progress?
    if files == nil, let disk = place.disk, making == nil,
      let data = try? Data(contentsOf: MachinePlace.vm(in: disk).appending(path: Self.progressFile))
    {
      previous = try? JSONDecoder().decode(Progress.self, from: data)
    }
    return MachineDetails(
      startFree: Disk.free(at: Disk.start), volumeFree: volume.flatMap(Disk.free),
      held: held, copies: copies, running: run?.size, damaged: files?.state == .damaged,
      hasSetup: files?.kept.contains(.setup) == true,
      hasRunCopy: files?.kept.contains(.beforeRun) == true,
      runCopyDate: try? files?.folder(of: .beforeRun).resourceValues(forKeys: [.creationDateKey])
        .creationDate,
      pending: cleanupPending,
      warning: warning, interrupted: previous?.step, fault: previous?.fault)
  }
}
