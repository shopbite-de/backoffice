/**
 * The bell of this device, for whatever a page wants to be noticed. Sound is per device (localStorage). Whether it can be
 * heard only the browser knows, so the state of the `AudioContext` decides and nothing else:
 *
 * | sound                                    | chime                              | hint (`needsTap`) | vibration              |
 * | ---------------------------------------- | ---------------------------------- | ----------------- | ---------------------- |
 * | on, the context is `running`             | yes                                | no                | yes                    |
 * | on, there is none yet, or it is anything | no, and not made up for later      | yes               | if the browser does it |
 * | else                                     |                                    |                   |                        |
 * | on, the browser has no sound at all      | no                                 | no, no tap helps  | yes                    |
 * | off                                      | no                                 | no                | yes                    |
 *
 * | event                                    | the context                                                             |
 * | ---------------------------------------- | ----------------------------------------------------------------------- |
 * | the page opens, a tap on an earlier page | is made. Chromium lets it run at once; Safari may keep it `suspended`   |
 * | of this tab counts (`userActivation`)    | until a tap on this one                                                 |
 * | any tap or key, sound is on              | is made, or woken when it does not run                                  |
 * | a call, a long sleep                     | is `interrupted` or `suspended`: the hint is back, the next tap wakes it |
 * | sound is switched on                     | as with a tap                                                           |
 *
 * For a finger the tap counts when it is lifted, for a mouse when it is pressed; so every part of a tap tries it.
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
const TAPS = ["pointerdown", "pointerup", "click", "keydown"] as const;
export type Tune = keyof typeof TUNES;

export function useBell() {
  const soundOn = ref(true);
  const isRunning = ref(false);
  /** false where no tap would help */
  const canSound = ref(false);
  const needsTap = computed(() => soundOn.value && canSound.value && !isRunning.value);
  let audio: AudioContext | null = null;
  const playing = new Set<GainNode>();

  function chime({ notes, gap }: (typeof TUNES)[Tune]) {
    // in one that stands still the notes would wait, and ring when it runs again
    if (audio?.state !== "running") return;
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
      playing.add(gain);
      osc.onended = () => playing.delete(gain);
      osc.start(start);
      osc.stop(start + 0.5);
    }
  }

  function follow() {
    isRunning.value = audio?.state === "running";
    if (isRunning.value) return;
    playing.forEach((note) => note.disconnect());
    playing.clear();
  }
  function wake() {
    if (!soundOn.value || audio?.state === "running") return;
    try {
      if (!audio) {
        audio = new AudioContext();
        audio.addEventListener("statechange", follow);
      }
      canSound.value = true;
      // refused, or never answered: the state says so
      audio.resume().then(follow, follow);
    } catch {
      canSound.value = !!audio;
    }
    follow();
  }

  onMounted(() => {
    try {
      soundOn.value = localStorage.getItem(KEY) !== "0";
    } catch {
      soundOn.value = true;
    }
    canSound.value = "AudioContext" in window;
    if (canSound.value && navigator.userActivation?.hasBeenActive) wake();
    TAPS.forEach((name) => document.addEventListener(name, wake, { capture: true, passive: true }));
  });
  onBeforeUnmount(() => {
    TAPS.forEach((name) => document.removeEventListener(name, wake, { capture: true }));
    audio?.removeEventListener("statechange", follow);
    void audio?.close();
  });

  watch(soundOn, (on) => {
    try {
      localStorage.setItem(KEY, on ? "1" : "0");
    } catch {
      // private mode
    }
    if (on && canSound.value) wake();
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
