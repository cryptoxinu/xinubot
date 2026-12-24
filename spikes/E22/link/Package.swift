// swift-tools-version:6.0
import PackageDescription

let package = Package(
  name: "XinuLinkSpike",
  platforms: [.macOS(.v15), .iOS(.v18)],
  products: [.library(name: "XinuLink", targets: ["XinuLink"]), .executable(name: "xlink", targets: ["xlink"])],
  dependencies: [.package(url: "https://github.com/n0-computer/iroh-ffi.git", exact: "2.0.0")],
  targets: [
    .target(name: "XinuLink", dependencies: [.product(name: "IrohLib", package: "iroh-ffi")],
      swiftSettings: [.swiftLanguageMode(.v5)]),
    .executableTarget(name: "xlink", dependencies: ["XinuLink"], swiftSettings: [.swiftLanguageMode(.v5)]),
  ])
