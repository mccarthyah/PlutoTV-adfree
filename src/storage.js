import AsyncStorage from '@react-native-async-storage/async-storage';

const KEY = '@pluto-webos/library-v1';

export async function readLibrary() {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    return raw ? JSON.parse(raw) : {};
  } catch (error) {
    console.log('STORAGE READ ERROR', String(error));
    return {};
  }
}

let pending = Promise.resolve();

export function writeLibrary(data) {
  const snapshot = JSON.stringify(data);

  pending = pending.catch(() => {}).then(() =>
    AsyncStorage.setItem(KEY, snapshot)
  ).catch(error => {
    console.log('STORAGE WRITE ERROR', String(error));
  });

  return pending;
}
