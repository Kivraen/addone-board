import MetalKit
import SwiftUI

/// Resources are loaded once for the life of the board. A still preview needs no draw loop.
@MainActor
final class BoardRenderer: NSObject {
    private let queue: MTLCommandQueue
    private let pipeline: MTLRenderPipelineState
    private let depth: MTLDepthStencilState
    private let geometry: MTLBuffer
    private let textures: [MTLTexture]
    weak var view: MTKView?

    private enum ResourceError: Error { case unavailable(String) }
    private static func url(_ name: String, _ ext: String) throws -> URL {
        guard let url = Bundle.main.url(forResource: name, withExtension: ext) else {
            throw ResourceError.unavailable(name)
        }
        return url
    }

    init(device: MTLDevice, view: MTKView) throws {
        self.view = view
        guard let queue = device.makeCommandQueue() else { throw ResourceError.unavailable("queue") }
        self.queue = queue
        let data = try Data(contentsOf: Self.url("Exterior","bin"))
        guard data.count > 0, data.count % 48 == 0,
              let mesh = data.withUnsafeBytes({ raw in
                  device.makeBuffer(bytes: raw.baseAddress!,length: data.count,options: .storageModeShared)
              }) else { throw ResourceError.unavailable("mesh") }
        geometry = mesh
        let source = try String(contentsOf: Self.url("Board.metal","txt"),encoding: .utf8)
        let shaders = try device.makeLibrary(source: source, options: nil)
        let format = MTLRenderPipelineDescriptor()
        format.vertexFunction = shaders.makeFunction(name: "projectBoard")
        format.fragmentFunction = shaders.makeFunction(name: "illuminate")
        format.colorAttachments[0].pixelFormat = .bgra8Unorm
        format.depthAttachmentPixelFormat = .depth32Float
        format.rasterSampleCount = view.sampleCount
        pipeline = try device.makeRenderPipelineState(descriptor: format)
        let spec = MTLDepthStencilDescriptor()
        spec.depthCompareFunction = .less
        spec.isDepthWriteEnabled = true
        guard let state = device.makeDepthStencilState(descriptor: spec) else { throw ResourceError.unavailable("depth") }
        depth = state
        textures = try ["Chalk","Plain","Stage","Bounce","Daylight"].map { name in
            try Self.loadTexture(name, device: device)
        }
    }

    private static func loadTexture(_ name: String, device: MTLDevice) throws -> MTLTexture {
        let url = try Self.url(name, "png")
        guard let cg = UIImage(contentsOfFile: url.path)?.cgImage else { throw ResourceError.unavailable(name) }
        return try MTKTextureLoader(device: device).newTexture(cgImage: cg, options: [
            .SRGB: false, .textureUsage: MTLTextureUsage.shaderRead.rawValue
        ])
    }

    func draw(pose: SIMD2<Float>, brightness: Float, pulse: Float, weeks: [UInt32], picture: [UInt32], caseColor: SIMD3<Float>?) {
        guard let view, view.bounds.width>0, view.bounds.height>0,
              let command = queue.makeCommandBuffer(), let pass = view.currentRenderPassDescriptor,
              let frame = view.currentDrawable, let encoder = command.makeRenderCommandEncoder(descriptor: pass) else { return }
        var state = SIMD4<Float>(pose.x,pose.y,brightness,pulse)
        encoder.setRenderPipelineState(pipeline)
        encoder.setDepthStencilState(depth)
        encoder.setVertexBuffer(geometry, offset: 0, index: 0)
        encoder.setVertexBytes(&state,length: 16,index: 1)
        encoder.setFragmentBytes(&state,length: 16,index: 0)
        weeks.withUnsafeBytes { bytes in
            encoder.setFragmentBytes(bytes.baseAddress!,length: bytes.count,index: 1)
        }
        picture.withUnsafeBytes { bytes in
            encoder.setFragmentBytes(bytes.baseAddress!,length: bytes.count,index: 3)
        }
        // Chalk is the speckled white case. Plain is the same case without its color, for any other one.
        var body = caseColor.map { SIMD4<Float>($0, 1) } ?? .zero
        encoder.setFragmentBytes(&body,length: 16,index: 2)
        encoder.setFragmentTexture(textures[caseColor == nil ? 0 : 1], index: 0)
        for i in 1...3 { encoder.setFragmentTexture(textures[i+1], index: i) }
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: geometry.length/16)
        encoder.endEncoding()
        command.present(frame)
        command.commit()
    }
}
