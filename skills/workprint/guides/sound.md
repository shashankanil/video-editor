---
name: sound
description: Music, voice-overs, levels and speech. Use when a film has people talking, needs music, or sounds uneven.
---

# Sound

You can't listen, but you can measure and read. `inspect` gives loudness, silence and the wave, and `transcribe` then `inspect` with `want: ["speech"]` gives the words and their times.

1. **Even out the voices first.** `inspect` each talking clip's file for `loudness`. Bring them within about 2 LUFS of each other with `update_clip` and `volume`: twice the number is 6 dB louder. Wind and handling noise in a shot nobody speaks in: `volume: 0`.
2. **Music goes under with `add_sound`.** Start around `volume: 0.4` with `duck: 0.25`, so it drops while people talk and comes back between. It makes room for clips, layers and every sound that has no `duck`. Give it `fade_out: 2`. Without speech, use `volume: 0.8` and no `duck`.
3. **A voice-over** is a sound too, at `volume: 1`. Name it when you `transcribe`, because only the clips' own speech is found by itself. Give it no `duck`, and the music drops for it too.
4. **Cut to the music** by its loud moments: `inspect` the file for `waveform` and put joins on the jumps.
5. **Check:** `inspect` the film for `loudness`. Speech films usually land between -20 and -14 LUFS, with the peak under -1 dB. `export` with `loudness: -14` sets the final level, so only the balance is up to you.

Tell the user you balanced it by numbers, and ask them to listen once before they send it anywhere.
