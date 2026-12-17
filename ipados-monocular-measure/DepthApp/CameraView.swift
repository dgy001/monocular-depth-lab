import SwiftUI

struct CameraView: View {
    @StateObject private var model = DataModel()

    var body: some View {
        ZStack {
            ViewfinderView(session: model.session)
                .ignoresSafeArea()

            if model.showDepthOverlay {
                DepthView(image: $model.depthImage)
                    .opacity(0.28)
                    .blendMode(.screen)
                    .ignoresSafeArea()
            }

            CrosshairView(stability: model.reading.stability)

            VStack(spacing: 0) {
                topBar
                    .padding(.horizontal, 18)
                    .padding(.top, 16)

                Spacer()

                measurementPanel
                    .padding(.horizontal, 18)
                    .padding(.bottom, 24)
            }
        }
        .task {
            model.start()
        }
        .onDisappear {
            model.pause()
        }
        .statusBar(hidden: true)
    }

    private var topBar: some View {
        HStack(spacing: 10) {
            statusPill(text: model.reading.trackingLabel, systemImage: "dot.radiowaves.left.and.right")
            statusPill(text: model.modelStatus, systemImage: "brain.head.profile")
            Spacer(minLength: 8)
            iconButton(
                systemImage: model.showDepthOverlay ? "eye.fill" : "eye.slash.fill",
                label: model.showDepthOverlay ? "隐藏深度图" : "显示深度图",
                action: model.toggleDepthOverlay
            )
            iconButton(systemImage: "arrow.counterclockwise", label: "重置尺度", action: model.resetScale)
        }
    }

    private var measurementPanel: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .lastTextBaseline) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("目标距离")
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(.secondary)
                    Text(model.reading.formattedMeters)
                        .font(.system(size: 46, weight: .semibold, design: .rounded))
                        .monospacedDigit()
                        .minimumScaleFactor(0.7)
                        .lineLimit(1)
                }
                Spacer()
                VStack(alignment: .trailing, spacing: 4) {
                    Text(model.reading.confidenceLabel)
                        .font(.system(size: 15, weight: .semibold))
                    Text(model.reading.sourceLabel)
                        .font(.system(size: 12, weight: .regular))
                        .foregroundStyle(.secondary)
                }
            }

            HStack(spacing: 12) {
                stabilityBar
                Text(String(format: "%.0f fps", model.reading.fps))
                    .font(.system(size: 12, weight: .medium))
                    .monospacedDigit()
                    .foregroundStyle(.secondary)
                    .frame(width: 52, alignment: .trailing)
            }
        }
        .padding(16)
        .background(.ultraThinMaterial)
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .stroke(.white.opacity(0.18), lineWidth: 1)
        )
    }

    private var stabilityBar: some View {
        GeometryReader { geometry in
            ZStack(alignment: .leading) {
                Capsule()
                    .fill(.white.opacity(0.18))
                Capsule()
                    .fill(stabilityColor)
                    .frame(width: max(8, geometry.size.width * CGFloat(model.reading.stability)))
            }
        }
        .frame(height: 6)
    }

    private var stabilityColor: Color {
        switch model.reading.stability {
        case 0.75...:
            return .green
        case 0.45..<0.75:
            return .yellow
        default:
            return .orange
        }
    }

    private func statusPill(text: String, systemImage: String) -> some View {
        Label(text, systemImage: systemImage)
            .font(.system(size: 12, weight: .medium))
            .lineLimit(1)
            .foregroundStyle(.primary)
            .padding(.horizontal, 10)
            .frame(height: 34)
            .background(.ultraThinMaterial)
            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
    }

    private func iconButton(systemImage: String, label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(.system(size: 15, weight: .semibold))
                .frame(width: 38, height: 34)
        }
        .buttonStyle(.plain)
        .foregroundStyle(.primary)
        .background(.ultraThinMaterial)
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        .accessibilityLabel(label)
    }
}

private struct CrosshairView: View {
    let stability: Float

    var body: some View {
        ZStack {
            Circle()
                .stroke(Color.white.opacity(0.9), lineWidth: 1.5)
                .frame(width: 42, height: 42)
            Circle()
                .stroke(ringColor.opacity(0.95), lineWidth: 3)
                .frame(width: 52, height: 52)
            Rectangle()
                .fill(Color.white.opacity(0.9))
                .frame(width: 1, height: 18)
            Rectangle()
                .fill(Color.white.opacity(0.9))
                .frame(width: 18, height: 1)
        }
        .shadow(color: .black.opacity(0.45), radius: 4, x: 0, y: 1)
    }

    private var ringColor: Color {
        switch stability {
        case 0.75...:
            return .green
        case 0.45..<0.75:
            return .yellow
        default:
            return .orange
        }
    }
}
