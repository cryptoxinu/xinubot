import Darwin
import Foundation

// measure.swift <process id> <settle seconds> <idle seconds>: what a process uses while nobody touches it, from the
// accounts of the system. It sleeps in between and asks the process for nothing, so it does not wake it either.

func fail(_ words: String) -> Never {
  FileHandle.standardError.write(Data("measure: \(words)\n".utf8))
  exit(1)
}

func used(by process: Int32) -> rusage_info_v4 {
  var info = rusage_info_v4()
  let answer = withUnsafeMutablePointer(to: &info) {
    $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) {
      proc_pid_rusage(process, RUSAGE_INFO_V4, $0)
    }
  }
  guard answer == 0 else { fail("the app is gone") }
  return info
}

/// The accounts count processor time in the ticks of the machine.
func seconds(_ info: rusage_info_v4) -> Double {
  var base = mach_timebase_info_data_t()
  mach_timebase_info(&base)
  let ticks = Double(info.ri_user_time) + Double(info.ri_system_time)
  return ticks * Double(base.numer) / Double(base.denom) / 1_000_000_000
}

let numbers = CommandLine.arguments.dropFirst().compactMap { Int32($0) }
guard numbers.count == 3, numbers[1] >= 0, numbers[2] > 0 else {
  fail("usage: measure.swift <process id> <settle seconds> <idle seconds>")
}
let (process, settle, idle) = (numbers[0], numbers[1], numbers[2])

sleep(UInt32(settle))
let before = used(by: process)
sleep(UInt32(idle))
let after = used(by: process)

func megabytes(_ bytes: UInt64) -> String { String(format: "%.0f MB", Double(bytes) / 1_048_576) }
func perMinute(_ now: UInt64, _ then: UInt64) -> String {
  String(format: "%.1f a minute", Double(now - then) * 60 / Double(idle))
}
let spent = seconds(after) - seconds(before)
print(
  "memory after \(settle) s: \(megabytes(before.ri_phys_footprint)), resident \(megabytes(before.ri_resident_size))"
)
print("memory after \(settle + idle) s: \(megabytes(after.ri_phys_footprint))")
print(
  "processor over \(idle) idle s: "
    + String(format: "%.2f s, %.2f %%", spent, spent * 100 / Double(idle)))
print(
  "wake-ups by timers and calls: \(perMinute(after.ri_interrupt_wkups, before.ri_interrupt_wkups))")
print(
  "wake-ups of a sleeping processor: \(perMinute(after.ri_pkg_idle_wkups, before.ri_pkg_idle_wkups))"
)
