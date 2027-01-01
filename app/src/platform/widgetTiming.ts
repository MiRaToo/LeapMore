type WidgetPhase = 'launch' | 'state-ready' | 'review' | 'sending' | 'accepted' | 'waiting' |
  'confirmed' | 'saved' | 'preheatSaved' | 'preparationSaved' | 'unconfirmed' | 'failed';

// Keep the latest point for each phase in the WebView's Performance timeline.
export function markWidgetTiming(phase: WidgetPhase, receivedAt?: number) {
  const prefix = 'leapmore.widget.';
  const name = prefix + phase;
  if (phase === 'launch') {
    for (const entry of performance.getEntriesByType('mark')) {
      if (entry.name.startsWith(prefix)) performance.clearMarks(entry.name);
    }
  }
  const receivedToWebMs = receivedAt === undefined ? NaN : Date.now() - receivedAt;
  performance.clearMarks(name);
  if (receivedToWebMs >= 0 && receivedToWebMs <= 300_000) {
    try {
      performance.mark(name, { detail: { receivedToWebMs } });
      return;
    } catch { /* Older WebView */ }
  }
  performance.mark(name);
}
