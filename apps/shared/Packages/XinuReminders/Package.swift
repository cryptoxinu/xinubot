// swift-tools-version: 6.4
import PackageDescription

// Reminders on the owner's device: what it holds for the time without a network, and what a notice of one can answer.
let package = Package(
  name: "XinuReminders",
  defaultLocalization: "en",
  platforms: [.iOS("27.0"), .macOS("27.0")],
  products: [.library(name: "XinuReminders", targets: ["XinuReminders"])],
  dependencies: [
    .package(path: "../XinuCards"), .package(path: "../XinuPlatform"),
    .package(path: "../XinuProtocol"), .package(path: "../XinuStore"),
    .package(path: "../XinuSync"),
  ],
  targets: [
    .target(
      name: "XinuReminders",
      dependencies: [
        "XinuCards", "XinuProtocol", "XinuStore", "XinuSync",
        .product(name: "XinuPlatform", package: "XinuPlatform"),
      ]),
    .testTarget(
      name: "XinuRemindersTests",
      dependencies: [
        "XinuReminders", "XinuCards", "XinuProtocol", "XinuStore", "XinuSync",
        .product(name: "XinuPlatform", package: "XinuPlatform"),
      ]),
  ],
  swiftLanguageModes: [.v6]
)
