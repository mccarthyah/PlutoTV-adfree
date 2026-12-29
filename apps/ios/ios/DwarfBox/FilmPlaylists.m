#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(FilmPlaylists, NSObject)

RCT_EXTERN_METHOD(publish:(NSDictionary *)texts
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

@end
