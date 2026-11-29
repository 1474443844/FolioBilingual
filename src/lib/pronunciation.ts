let activeAudio: HTMLAudioElement | null = null;

function isSafeHttpsAudioUrl(url?: string): url is string {
  if (!url || typeof url !== 'string') return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function speakWithTts(text: string, accent: 'uk' | 'us' = 'us'): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  const clean = text.trim();
  if (!clean) return;
  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(clean);
  const hasChinese = /[\u4e00-\u9fff]/.test(clean);
  utter.lang = hasChinese ? 'zh-CN' : accent === 'uk' ? 'en-GB' : 'en-US';
  utter.rate = 0.94;
  window.speechSynthesis.speak(utter);
}

/**
 * Play real authoritative dictionary pronunciation audio when available,
 * gracefully falling back to browser SpeechSynthesis if playback fails or is blocked.
 */
export function playPronunciation(options: {
  word: string;
  audioUrl?: string;
  accent?: 'uk' | 'us';
}): void {
  const { word, audioUrl, accent = 'us' } = options;

  if (activeAudio) {
    try {
      activeAudio.pause();
      activeAudio.currentTime = 0;
    } catch {
      // ignore cleanup error
    }
    activeAudio = null;
  }

  if (typeof window !== 'undefined' && isSafeHttpsAudioUrl(audioUrl)) {
    try {
      const audio = new Audio(audioUrl);
      activeAudio = audio;
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {
          if (activeAudio === audio) activeAudio = null;
          speakWithTts(word, accent);
        });
      }
      audio.onerror = () => {
        if (activeAudio === audio) activeAudio = null;
        speakWithTts(word, accent);
      };
      return;
    } catch {
      // fall through to TTS
    }
  }

  speakWithTts(word, accent);
}
