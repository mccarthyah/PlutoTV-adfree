import AsyncStorage from '@react-native-async-storage/async-storage';
const key = '@dwarfbox/playback-reports-v1';
let queue = Promise.resolve();
export async function readReports() {
  const data = JSON.parse(await AsyncStorage.getItem(key) || '[]');
  return Array.isArray(data) ? data : [];
}
export function saveReport(message) {
  const work = queue.then(async () => {
    const entries = await readReports();
    await AsyncStorage.setItem(key, JSON.stringify([{time: new Date().toISOString(), message}, ...entries].slice(0, 20)));
    await AsyncStorage.setItem('@dwarfbox/last-playback-report', message);
  });
  queue = work.catch(() => {});
  return work;
}
