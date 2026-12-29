// swift-tools-version: 6.4
import PackageDescription

// The target XinuFeatures names no signer. XinuVerify holds none, and `FeatureContract` looks at the imports.
let package = Package(
  name: "XinuFeatures",
  defaultLocalization: "en",
  platforms: [.iOS("27.0"), .macOS("27.0")],
  products: [
    .library(name: "XinuFeatures", targets: ["XinuFeatures"]),
    .library(name: "XinuDemo", targets: ["XinuDemo"]),
  ],
  dependencies: [
    .package(path: "../XinuProtocol"), .package(path: "../XinuPlatform"),
    .package(path: "../XinuSecurity"), .package(path: "../XinuStore"),
    .package(path: "../XinuSync"),
    .package(path: "../XinuCards"), .package(path: "../Look"), .package(path: "../XinuSeal"),
    .package(path: "../XinuKit"),
    .package(path: "../XinuRooms"), .package(path: "../XinuReminders"),
    .package(path: "../XinuSpeech"),
  ],
  targets: [
    .target(
      name: "XinuFeatures",
      dependencies: [
        "Look", "XinuSeal", "XinuProtocol", "XinuStore", "XinuSync", "XinuCards", "XinuKit",
        "XinuRooms", "XinuReminders", "XinuSpeech",
        .product(name: "XinuCardsTesting", package: "XinuCards"),
        .product(name: "XinuSigning", package: "XinuProtocol"),
        .product(name: "XinuWords", package: "XinuProtocol"),
        .product(name: "XinuCompat", package: "XinuPlatform"),
        .product(name: "XinuVerify", package: "XinuSecurity"),
      ], path: "Sources"),
    // The app on an invented daemon, for the simulator and the UI tests. It is empty in a release build.
    .target(
      name: "XinuDemo",
      dependencies: [
        "XinuFeatures", "Look", "XinuProtocol", "XinuStore", "XinuSync", "XinuCards", "XinuRooms",
        "XinuSpeech", .product(name: "XinuSpeechTesting", package: "XinuSpeech"),
        .product(name: "XinuPlatform", package: "XinuPlatform"),
        .product(name: "XinuCompat", package: "XinuPlatform"),
        .product(name: "XinuSecurity", package: "XinuSecurity"),
        .product(name: "XinuSigning", package: "XinuProtocol"),
        .product(name: "XinuVerify", package: "XinuSecurity"),
      ], path: "Demo"),
    .testTarget(
      name: "XinuFeaturesTests",
      dependencies: [
        "XinuFeatures", "XinuDemo", "Look", "XinuProtocol", "XinuStore", "XinuSync", "XinuCards",
        "XinuKit", "XinuRooms", "XinuReminders", "XinuSpeech",
        .product(name: "XinuCompat", package: "XinuPlatform"),
        .product(name: "XinuVaultBox", package: "XinuProtocol"),
        .product(name: "XinuCardsTesting", package: "XinuCards"),
        .product(name: "XinuSpeechTesting", package: "XinuSpeech"),
      ], exclude: ["Pictures"]),
  ],
  swiftLanguageModes: [.v6]
)
