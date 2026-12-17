import ARKit
import CoreImage
import CoreML
import SwiftUI
import os

private let logger = Logger(subsystem: "app.monocular.measure", category: "Depth")
private let targetSize = CGSize(width: 518, height: 392)

struct DistanceReading {
    var meters: Float?
    var stability: Float
    var confidenceLabel: String
    var trackingLabel: String
    var sourceLabel: String
    var fps: Double

    static let empty = DistanceReading(
        meters: nil,
        stability: 0,
        confidenceLabel: "校准中",
        trackingLabel: "初始化",
        sourceLabel: "等待尺度",
        fps: 0
    )

    var formattedMeters: String {
        guard let meters else { return "--" }
        if meters < 1 {
            return String(format: "%.0f cm", meters * 100)
        }
        return String(format: "%.2f m", meters)
    }
}

final class DataModel: NSObject, ObservableObject {
    let session = ARSession()
    private let context = CIContext(options: [.cacheIntermediates: false])
    private let clock = ContinuousClock()
    private var model: DepthAnythingV2SmallF16?
    private let inputPixelBuffer: CVPixelBuffer
    private let frameLock = OSAllocatedUnfairLock<ARFrame?>(uncheckedState: nil)
    private var inferenceTask: Task<Void, Never>?
    private var inverseDepthScale: Float?
    private var smoothedDistance: Float?
    private var recentDistances = [Float]()
    private var inferenceTimes = [ContinuousClock.Instant]()

    @Published var depthImage: Image?
    @Published var reading = DistanceReading.empty
    @Published var showDepthOverlay = true
    @Published var modelStatus = "模型加载中"

    override init() {
        var buffer: CVPixelBuffer!
        let attributes = [
            kCVPixelBufferCGImageCompatibilityKey: true,
            kCVPixelBufferCGBitmapContextCompatibilityKey: true
        ] as CFDictionary
        let status = CVPixelBufferCreate(
            kCFAllocatorDefault,
            Int(targetSize.width),
            Int(targetSize.height),
            kCVPixelFormatType_32ARGB,
            attributes,
            &buffer
        )
        guard status == kCVReturnSuccess else {
            fatalError("Failed to create the reusable model input buffer.")
        }
        inputPixelBuffer = buffer
        super.init()
        session.delegate = self
    }

    func start() {
        guard inferenceTask == nil else { return }
        guard ARWorldTrackingConfiguration.isSupported else {
            reading.trackingLabel = "设备不支持"
            reading.confidenceLabel = "ARKit 不可用"
            return
        }

        let configuration = ARWorldTrackingConfiguration()
        configuration.worldAlignment = .gravity
        configuration.environmentTexturing = .none
        configuration.planeDetection = []
        configuration.frameSemantics = []
        if #available(iOS 13.4, *) {
            configuration.sceneReconstruction = []
        }

        session.run(configuration, options: [.resetTracking, .removeExistingAnchors])
        inferenceTask = Task(priority: .userInitiated) {
            await runModelLoop()
        }
    }

    func pause() {
        inferenceTask?.cancel()
        inferenceTask = nil
        session.pause()
    }

    func toggleDepthOverlay() {
        showDepthOverlay.toggle()
    }

    func resetScale() {
        inverseDepthScale = nil
        smoothedDistance = nil
        recentDistances.removeAll(keepingCapacity: true)
        Task { @MainActor in
            reading.confidenceLabel = "重新校准"
            reading.sourceLabel = "等待尺度"
        }
    }

    private func runModelLoop() async {
        do {
            try loadModel()
        } catch {
            logger.error("Model loading failed: \(error.localizedDescription)")
            await MainActor.run {
                modelStatus = "模型不可用"
                reading.confidenceLabel = "模型错误"
            }
            return
        }

        while !Task.isCancelled {
            guard let frame = frameLock.withLock({ $0 }) else {
                try? await Task.sleep(for: .milliseconds(20))
                continue
            }

            do {
                try await performInference(on: frame)
            } catch {
                logger.error("Inference failed: \(error.localizedDescription)")
            }

            try? await Task.sleep(for: .milliseconds(8))
        }
    }

    private func loadModel() throws {
        let configuration = MLModelConfiguration()
        configuration.computeUnits = .all
        model = try DepthAnythingV2SmallF16(configuration: configuration)
        Task { @MainActor in
            modelStatus = "Depth Anything V2"
        }
    }

    private func performInference(on frame: ARFrame) async throws {
        guard let model else { return }

        let pixelBuffer = frame.capturedImage
        let originalSize = CGSize(
            width: CVPixelBufferGetWidth(pixelBuffer),
            height: CVPixelBufferGetHeight(pixelBuffer)
        )
        let inputImage = CIImage(cvPixelBuffer: pixelBuffer).resized(to: targetSize)
        context.render(inputImage, to: inputPixelBuffer)

        let result = try model.prediction(image: inputPixelBuffer)
        let depthBuffer = result.depth
        let rawDepth = depthBuffer.medianSample(atNormalized: CGPoint(x: 0.5, y: 0.5), radius: 4)
        let arDistance = estimateCenterDistance(from: frame)
        let metricDistance = fuse(rawDepth: rawDepth, arDistance: arDistance)
        let depthPreview = CIImage(cvPixelBuffer: depthBuffer)
            .resized(to: originalSize)
            .image(using: context)

        recordInferenceTick()
        let stability = stabilityScore(for: metricDistance)
        let confidence = confidenceLabel(distance: metricDistance, arDistance: arDistance, stability: stability)
        let source = sourceLabel(distance: metricDistance, arDistance: arDistance)
        let fps = currentFPS()

        await MainActor.run {
            depthImage = depthPreview
            reading = DistanceReading(
                meters: metricDistance,
                stability: stability,
                confidenceLabel: confidence,
                trackingLabel: reading.trackingLabel,
                sourceLabel: source,
                fps: fps
            )
        }
    }

    private func estimateCenterDistance(from frame: ARFrame) -> Float? {
        let cameraTransform = frame.camera.transform
        let origin = SIMD3<Float>(
            cameraTransform.columns.3.x,
            cameraTransform.columns.3.y,
            cameraTransform.columns.3.z
        )
        let direction = -SIMD3<Float>(
            cameraTransform.columns.2.x,
            cameraTransform.columns.2.y,
            cameraTransform.columns.2.z
        )
        let query = ARRaycastQuery(
            origin: origin,
            direction: simd_normalize(direction),
            allowing: .estimatedPlane,
            alignment: .any
        )
        guard let result = session.raycast(query).first else {
            return nil
        }
        let hit = SIMD3<Float>(
            result.worldTransform.columns.3.x,
            result.worldTransform.columns.3.y,
            result.worldTransform.columns.3.z
        )
        return simd_distance(origin, hit)
    }

    private func fuse(rawDepth: Float?, arDistance: Float?) -> Float? {
        guard let rawDepth, rawDepth.isFinite, rawDepth > 0.0001 else {
            return arDistance
        }

        if let arDistance, arDistance.isFinite, arDistance > 0.05, arDistance < 20 {
            let observedScale = arDistance * rawDepth
            if observedScale.isFinite {
                inverseDepthScale = smooth(previous: inverseDepthScale, next: observedScale, alpha: 0.12)
            }
        }

        guard let inverseDepthScale else {
            return arDistance
        }

        let depthDistance = inverseDepthScale / rawDepth
        let fusedDistance: Float
        if let arDistance {
            fusedDistance = depthDistance * 0.65 + arDistance * 0.35
        } else {
            fusedDistance = depthDistance
        }
        let clamped = min(max(fusedDistance, 0.05), 20)
        smoothedDistance = smooth(previous: smoothedDistance, next: clamped, alpha: 0.22)
        return smoothedDistance
    }

    private func smooth(previous: Float?, next: Float, alpha: Float) -> Float {
        guard let previous else { return next }
        return previous + (next - previous) * alpha
    }

    private func recordInferenceTick() {
        let now = clock.now
        inferenceTimes.append(now)
        inferenceTimes = inferenceTimes.filter { now - $0 < Duration.seconds(1) }
    }

    private func currentFPS() -> Double {
        Double(inferenceTimes.count)
    }

    private func stabilityScore(for distance: Float?) -> Float {
        guard let distance else { return 0 }
        recentDistances.append(distance)
        if recentDistances.count > 18 {
            recentDistances.removeFirst(recentDistances.count - 18)
        }
        guard recentDistances.count > 4 else { return 0.35 }
        let mean = recentDistances.reduce(0, +) / Float(recentDistances.count)
        let variance = recentDistances
            .map { pow($0 - mean, 2) }
            .reduce(0, +) / Float(recentDistances.count)
        let deviation = sqrt(variance)
        return max(0, min(1, 1 - deviation / max(mean * 0.08, 0.02)))
    }

    private func confidenceLabel(distance: Float?, arDistance: Float?, stability: Float) -> String {
        guard distance != nil else { return "校准中" }
        if arDistance == nil {
            return stability > 0.7 ? "估计稳定" : "估计中"
        }
        return stability > 0.7 ? "稳定" : "跟踪中"
    }

    private func sourceLabel(distance: Float?, arDistance: Float?) -> String {
        guard distance != nil else { return "等待尺度" }
        if arDistance == nil {
            return "DL 连续估计"
        }
        return "DL + AR 尺度"
    }
}

extension DataModel: ARSessionDelegate {
    func session(_ session: ARSession, didUpdate frame: ARFrame) {
        frameLock.withLock { $0 = frame }
        let label = trackingLabel(for: frame.camera.trackingState)
        Task { @MainActor in
            reading.trackingLabel = label
        }
    }

    func session(_ session: ARSession, cameraDidChangeTrackingState camera: ARCamera) {
        let label = trackingLabel(for: camera.trackingState)
        Task { @MainActor in
            reading.trackingLabel = label
        }
    }

    private func trackingLabel(for state: ARCamera.TrackingState) -> String {
        switch state {
        case .normal:
            return "追踪正常"
        case .notAvailable:
            return "追踪不可用"
        case .limited(let reason):
            switch reason {
            case .initializing:
                return "初始化"
            case .excessiveMotion:
                return "移动过快"
            case .insufficientFeatures:
                return "纹理不足"
            case .relocalizing:
                return "重定位"
            @unknown default:
                return "追踪受限"
            }
        }
    }
}

private extension CVPixelBuffer {
    func medianSample(atNormalized point: CGPoint, radius: Int) -> Float? {
        let width = CVPixelBufferGetWidth(self)
        let height = CVPixelBufferGetHeight(self)
        let x = min(max(Int(point.x * CGFloat(width)), 0), width - 1)
        let y = min(max(Int(point.y * CGFloat(height)), 0), height - 1)
        var values = [Float]()

        CVPixelBufferLockBaseAddress(self, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(self, .readOnly) }

        for sampleY in max(0, y - radius)...min(height - 1, y + radius) {
            for sampleX in max(0, x - radius)...min(width - 1, x + radius) {
                if let value = sample(x: sampleX, y: sampleY), value.isFinite, value > 0 {
                    values.append(value)
                }
            }
        }

        guard !values.isEmpty else { return nil }
        values.sort()
        return values[values.count / 2]
    }

    private func sample(x: Int, y: Int) -> Float? {
        let pixelFormat = CVPixelBufferGetPixelFormatType(self)
        let base: UnsafeMutableRawPointer?
        let bytesPerRow: Int
        if CVPixelBufferGetPlaneCount(self) > 0 {
            base = CVPixelBufferGetBaseAddressOfPlane(self, 0)
            bytesPerRow = CVPixelBufferGetBytesPerRowOfPlane(self, 0)
        } else {
            base = CVPixelBufferGetBaseAddress(self)
            bytesPerRow = CVPixelBufferGetBytesPerRow(self)
        }
        guard let base else { return nil }

        switch pixelFormat {
        case kCVPixelFormatType_OneComponent32Float:
            let offset = y * bytesPerRow / MemoryLayout<Float>.stride + x
            return base.assumingMemoryBound(to: Float.self)[offset]
        case kCVPixelFormatType_OneComponent16Half:
            let offset = y * bytesPerRow / MemoryLayout<UInt16>.stride + x
            let bits = base.assumingMemoryBound(to: UInt16.self)[offset]
            return Float(Float16(bitPattern: bits))
        case kCVPixelFormatType_OneComponent8:
            let offset = y * bytesPerRow + x
            return Float(base.assumingMemoryBound(to: UInt8.self)[offset]) / 255
        case kCVPixelFormatType_32BGRA, kCVPixelFormatType_32RGBA, kCVPixelFormatType_32ARGB:
            let offset = y * bytesPerRow + x * 4
            let bytes = base.assumingMemoryBound(to: UInt8.self)
            return (Float(bytes[offset]) + Float(bytes[offset + 1]) + Float(bytes[offset + 2])) / (3 * 255)
        default:
            return nil
        }
    }
}

private extension CIImage {
    func image(using context: CIContext) -> Image? {
        guard let cgImage = context.createCGImage(self, from: extent) else { return nil }
        return Image(decorative: cgImage, scale: 1, orientation: .up)
    }
}
