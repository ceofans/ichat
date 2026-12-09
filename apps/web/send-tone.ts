let audio: AudioContext | undefined;

export function prepareSendTone() {
  // Browsers require a user gesture here; the server confirmation arrives later.
  try {
    audio ??= new AudioContext();
    if (audio.state !== "running") void audio.resume().catch(() => {});
  } catch {
    // Messaging also works on devices where audio output is unavailable.
  }
}

export function playSendTone() {
  if (audio?.state !== "running") return;
  const start = audio.currentTime;
  const end = start + 0.12;
  const tone = audio.createOscillator();
  const volume = audio.createGain();
  tone.frequency.setValueAtTime(660, start);
  tone.frequency.exponentialRampToValueAtTime(880, start + 0.065);
  volume.gain.setValueAtTime(0, start);
  volume.gain.linearRampToValueAtTime(0.07, start + 0.008);
  volume.gain.exponentialRampToValueAtTime(0.0001, end);
  tone.connect(volume).connect(audio.destination);
  tone.onended = () => {
    tone.disconnect();
    volume.disconnect();
  };
  tone.start(start);
  tone.stop(end);
}
