/**
 * Phát âm thanh chuông báo nhẹ bằng Web Audio API (không cần file âm thanh ngoài).
 */
export function playCompletionChime(): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    const notes = [523.25, 659.25, 783.99, 1046.5]; // C5 -> E5 -> G5 -> C6
    const start = ctx.currentTime;

    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, start + idx * 0.11);

      gain.gain.setValueAtTime(0.001, start + idx * 0.11);
      gain.gain.exponentialRampToValueAtTime(0.14, start + idx * 0.11 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + idx * 0.11 + 0.35);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start + idx * 0.11);
      osc.stop(start + idx * 0.11 + 0.38);
    });

    setTimeout(() => {
      ctx.close().catch(() => undefined);
    }, 1500);
  } catch {
    // Bỏ qua nếu trình duyệt chặn AudioContext
  }
}

export async function requestDesktopNotificationPermission(): Promise<
  NotificationPermission | 'unsupported'
> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  if (Notification.permission === 'granted') {
    return 'granted';
  }
  return Notification.requestPermission();
}

export function sendDesktopNotification(title: string, body: string): void {
  try {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    if (Notification.permission === 'granted') {
      new Notification(title, {
        body,
        requireInteraction: false,
      });
    }
  } catch {
    // Bỏ qua nếu môi trường không hỗ trợ
  }
}
