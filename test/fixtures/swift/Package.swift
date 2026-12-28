// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "FixtureSwift",
    targets: [
        .executableTarget(name: "FixtureSwift", path: "Sources/FixtureSwift"),
        .testTarget(
            name: "FixtureSwiftTests",
            dependencies: ["FixtureSwift"],
            path: "Tests/FixtureSwiftTests"
        ),
    ]
)
