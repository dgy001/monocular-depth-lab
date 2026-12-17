import SwiftUI

struct DepthView: View {
    @Binding var image: Image?

    var body: some View {
        if let image {
            image
                .resizable()
                .aspectRatio(contentMode: .fill)
                .allowsHitTesting(false)
        } else {
            Color.clear
        }
    }
}
