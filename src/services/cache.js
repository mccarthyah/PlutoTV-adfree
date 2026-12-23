import AsyncStorage from
  '@react-native-async-storage/async-storage';

const KEY = '@pluto-webos/catalogue-cache-v2';

export async function readCache(provider) {
  try {
    const raw = await AsyncStorage.getItem(KEY);

    if (!raw) return null;

    const cached = JSON.parse(raw);

    return cached.provider === provider
      ? cached
      : null;

  } catch (error) {
    console.log('CACHE READ ERROR', String(error));
    return null;
  }
}

export async function writeCache(provider, items) {
  try {
    await AsyncStorage.setItem(
      KEY,
      JSON.stringify({
        provider,
        items,
        savedAt: Date.now(),
      })
    );
  } catch (error) {
    console.log('CACHE WRITE ERROR', String(error));
  }
}

export async function clearCache() {
  try {
    await AsyncStorage.removeItem(KEY);
  } catch (error) {
    console.log('CACHE CLEAR ERROR', String(error));
  }
}
