/**
 * The bell of this device, for whatever a page wants to be noticed. Sound is per device (localStorage), and browsers
 * allow it only after a tap or key on the page:
 *
 * | sound                      | chime                                                     | vibration            |
 * | -------------------------- | --------------------------------------------------------- | -------------------- |
 * | on, page tapped            | yes                                                       | yes                  |
 * | on, not tapped (`needsTap`) | no, and not made up for later; the page asks for the tap | if the browser does it |
 * | off                        | no                                                        | yes                  |
 *
 * A tap on an earlier page of this tab counts too: who comes from "Heute" has tapped already.
 *
 * | what rings        | sounds like                         | vibrates   |
 * | ----------------- | ----------------------------------- | ---------- |
 * | an order          | two rising notes, a kitchen bell    | two times  |
 * | a table request   | two falling notes, a door bell      | three times |
 */
const KEY = "sb-order-sound";
const TUNES = {
  order: { notes: [880, 1320], gap: 0.18, vibrate: [200, 100, 200] },
  request: { notes: [784, 587], gap: 0.34, vibrate: [120, 80, 120, 80, 120] },
};
export type Tune = keyof typeof TUNES;

export function useBell() {
  const soundOn = ref(true);
  const needsTap = ref(false);
  let audio: AudioContext | null = null;

  function chime({ notes, gap }: (typeof TUNES)[Tune]) {
    if (!audio) return;
    // nothing to download
    for (const [i, hz] of notes.entries()) {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = "sine";
      osc.frequency.value = hz;
      const start = audio.currentTime + i * gap;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.4, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.5);
      osc.connect(gain).connect(audio.destination);
      osc.start(start);
      osc.stop(start + 0.5);
    }
  }

  // browsers allow sound only after the person touched the page once
  function unlock() {
    if (!soundOn.value || audio) return;
    try {
      audio = new AudioContext();
      void audio.resume();
      needsTap.value = false;
    } catch {
      needsTap.value = false;
    }
  }

  onMounted(() => {
    try {
      soundOn.value = localStorage.getItem(KEY) !== "0";
    } catch {
      soundOn.value = true;
    }
    needsTap.value = soundOn.value && "AudioContext" in window;
    if (needsTap.value && navigator.userActivation?.hasBeenActive) unlock();
    document.addEventListener("pointerdown", unlock, { passive: true });
    document.addEventListener("keydown", unlock);
  });
  onBeforeUnmount(() => {
    document.removeEventListener("pointerdown", unlock);
    document.removeEventListener("keydown", unlock);
    void audio?.close();
  });

  watch(soundOn, (on) => {
    try {
      localStorage.setItem(KEY, on ? "1" : "0");
    } catch {
      // private mode
    }
    needsTap.value = on && !audio;
  });

  function ring(tune: Tune) {
    if (soundOn.value) chime(TUNES[tune]);
    try {
      navigator.vibrate?.(TUNES[tune].vibrate);
    } catch {
      // no vibration motor
    }
  }
  return { soundOn, needsTap, ring };
}
