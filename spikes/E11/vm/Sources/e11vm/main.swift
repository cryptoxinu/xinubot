import AppKit
import Virtualization

// e11vm facts                      what this Mac offers, and Apple's newest restore image for it
// e11vm create <folder> <image>    makes a guest from the image; no guest is started afterwards
// e11vm run <folder> [options]     runs it until `stop`, `kill` or `save`; commands come over <folder>/control
//   --memory <MB> --cpus <n> --card none|dead --seed <disk image> --provision --restore --proxy <port>
//   --keyboard usb|mac --keys view|window --window key|plain --place front|off|clear|back|never; <folder>/sharing leads to the Screen Sharing of the guest
// The password of --provision is read from E11_GUEST_PASSWORD, never from the arguments.

setvbuf(stdout, nil, _IOLBF, 0)
let arguments = Array(CommandLine.arguments.dropFirst())
func option(_ name: String) -> String? {
  guard let at = arguments.firstIndex(of: name), at + 1 < arguments.count else { return nil }
  return arguments[at + 1]
}
func say(_ text: String) { print(String(format: "%.3f %@", Date().timeIntervalSince1970, text)) }
func fail(_ text: String) -> Never { say("failed: \(text)"); exit(1) }

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
var keep: [AnyObject] = []

@MainActor func begin() {
  switch arguments.first {
  case "facts":
    say("supported \(VZVirtualMachine.isSupported)")
    say("cpus \(VZVirtualMachineConfiguration.minimumAllowedCPUCount) to \(VZVirtualMachineConfiguration.maximumAllowedCPUCount)")
    say("memory \(VZVirtualMachineConfiguration.minimumAllowedMemorySize >> 20) to \(VZVirtualMachineConfiguration.maximumAllowedMemorySize >> 20) MB")
    VZMacOSRestoreImage.fetchLatestSupported { result in
      switch result {
      case .success(let image):
        let v = image.operatingSystemVersion
        say("image \(v.majorVersion).\(v.minorVersion).\(v.patchVersion) \(image.buildVersion) \(image.url.absoluteString)")
        if let need = image.mostFeaturefulSupportedConfiguration {
          say("needs \(need.minimumSupportedCPUCount) cpus, \(need.minimumSupportedMemorySize >> 20) MB")
        } else { say("needs: this Mac cannot run it") }
        exit(0)
      case .failure(let error): fail("\(error as NSError)")
      }
    }
  case "create":
    guard arguments.count >= 3 else { fail("create <folder> <image>") }
    let creator = Creator(folder: URL(filePath: arguments[1]), image: URL(filePath: arguments[2]))
    keep.append(creator)
    creator.begin()
  case "run":
    guard arguments.count >= 2 else { fail("run <folder>") }
    let guest = Guest(folder: URL(filePath: arguments[1]))
    keep.append(guest)
    guest.begin()
  default:
    fail("facts, create or run")
  }
}
MainActor.assumeIsolated { begin() }
app.run()
