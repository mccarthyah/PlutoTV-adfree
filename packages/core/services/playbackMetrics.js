// Platform-neutral observational metrics. No playback or source changes.
export function createPlaybackMetrics() {
  let start = null, last = null, seekAt = -Infinity;
  let short = 0, candidates = 0, duration = 0, seeks = 0, jumps = 0;
  return {
    resetBuffer() { start = null; },
    seek(now) { seeks++; seekAt = now; start = null; },
    progress(position, now) {
      const jump = last !== null && Math.abs(position - last.position) > Math.max(3, (now - last.now) / 1000 * 2 + 2);
      last = {position, now};
      if (jump) { jumps++; seekAt = now; start = null; }
      return jump;
    },
    buffer(active, now) {
      if (active) { if (start === null) start = now; return null; }
      if (start === null) return null;
      const elapsed = Math.max(0, now - start); start = null;
      if (elapsed < 500 || now - seekAt < 1500) { short++; return null; }
      candidates++; duration += elapsed;
      return 'Buffer interval (candidate): ' + elapsed + ' ms';
    },
    summary() { return [
      'Seek callbacks: ' + seeks, 'Timeline jumps: ' + jumps,
      'Short/seek-associated buffer intervals: ' + short,
      'Candidate stalls (>=500 ms): ' + candidates,
      'Candidate stall time: ' + duration + ' ms',
      'Buffer interval open: ' + (start !== null ? 'Yes' : 'No')
    ]; }
  };
}
