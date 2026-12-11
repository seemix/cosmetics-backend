/** Короткий сигнал із двох нот через Web Audio, без звукового файлу. */
export const playChime = (context: AudioContext) => {
  const notes = [880, 1318.5]

  notes.forEach((frequency, index) => {
    const start = context.currentTime + index * 0.18
    const oscillator = context.createOscillator()
    const gain = context.createGain()

    oscillator.frequency.value = frequency
    gain.gain.setValueAtTime(0.0001, start)
    gain.gain.exponentialRampToValueAtTime(0.3, start + 0.02)
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.45)

    oscillator.connect(gain).connect(context.destination)
    oscillator.start(start)
    oscillator.stop(start + 0.5)
  })
}
