import AVFoundation
import React
import react_native_video

/// Hands the ad-free playlists written by film.js to AVPlayer, which cannot read them from
/// JavaScript. Only playlists pass through here: AVPlayer downloads the film's segments and keys
/// from the provider itself.
@objc(FilmPlaylists)
final class FilmPlaylists: RNVAVPlayerPlugin, AVAssetResourceLoaderDelegate {
  private var playlists: [String: Data] = [:]

  // React Native calls publish here, and AVPlayer asks for the playlists here.
  @objc var methodQueue: DispatchQueue { .main }
  @objc static func requiresMainQueueSetup() -> Bool { false }

  @objc(publish:resolve:reject:)
  func publish(_ texts: [String: String], resolve: RCTPromiseResolveBlock, reject _: RCTPromiseRejectBlock) {
    playlists = texts.mapValues { Data($0.utf8) }
    ReactNativeVideoManager.shared.registerPlugin(plugin: self)
    resolve(nil)
  }

  override func overridePlayerAsset(source _: VideoSource, asset: AVAsset) async -> OverridePlayerAssetResult? {
    guard let asset = asset as? AVURLAsset, asset.url.scheme == "asset" else { return nil }
    asset.resourceLoader.setDelegate(self, queue: .main)
    return OverridePlayerAssetResult(type: .full, asset: asset)
  }

  func resourceLoader(
    _: AVAssetResourceLoader,
    shouldWaitForLoadingOfRequestedResource request: AVAssetResourceLoadingRequest
  ) -> Bool {
    guard let url = request.request.url, let playlist = playlists[url.absoluteString] else { return false }
    request.contentInformationRequest?.contentType = "public.m3u-playlist"
    request.contentInformationRequest?.contentLength = Int64(playlist.count)
    if let wanted = request.dataRequest {
      let start = min(Int(wanted.requestedOffset), playlist.count)
      let end = wanted.requestsAllDataToEndOfResource
        ? playlist.count : min(start + wanted.requestedLength, playlist.count)
      wanted.respond(with: playlist.subdata(in: start..<end))
    }
    request.finishLoading()
    return true
  }
}
