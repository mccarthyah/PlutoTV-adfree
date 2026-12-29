# DwarfBox Architecture

DwarfBox is a single product with multiple platform frontends.

## Repository strategy

- main is the permanent production branch.
- Feature branches are temporary.
- Shared functionality must not be duplicated between platforms.
- Platform-specific changes should remain isolated.
- Shared changes require regression testing on supported platforms.

## Shared core

packages/core contains reusable application logic:

- Catalogue retrieval and normalization
- Category management
- Provider integration
- Networking
- Session management
- Source selection
- Ad-free film playlists
- Catalogue caching
- Library persistence

Existing src compatibility exports preserve webOS imports.

## Storage

React Native AsyncStorage is used on both platforms.

Existing storage keys must be retained for compatibility.

Storage is local to each device unless synchronization
is explicitly implemented.

## Platform-specific functionality

webOS:

- Native LG media playback
- Television interface
- Magic Remote navigation
- Existing native integrations

iOS:

- Native AVPlayer playback
- Touchscreen interface
- Mobile navigation
- Platform lifecycle management

## Playback

Use provider-authorized playback sources.

Platform-specific media format capabilities must be respected.

HLS is the preferred common streaming format.

## Distribution

webOS:
- IPK package

iOS:
- Unsigned ARM64 IPA
- No signing credentials required by CI
- Signing performed separately by the installer

## Testing

- Shared application tests
- Platform-specific build validation
- Physical-device regression testing
- Feature parity tracking

Successful compilation alone does not establish runtime parity.
