# Vocal Booth

A private vocal recording studio that runs in the browser (Windows, Mac, iPhone, Android).

- Record vocals over a beat you import, with metronome, count-in, loop and punch-in
- Autotune with key and scale, speed, amount and transpose (for harmonies), with a live tuner
- EQ with a response graph, compressor, noise gate, de-esser
- Reverb (vocal booth, plate, hall) and echo timed to the BPM
- Takes: newer takes play over older ones; pick any take on the Clip tab
- Move, trim, split, duplicate, fade and normalize clips, with undo
- Export the mix or each track (stems) as WAV (24-bit or 16-bit) or MP3

## Privacy

Everything you record stays in your browser's storage on your own device (IndexedDB).
Nothing is uploaded, there is no account, and the app loads nothing from other sites.
Exports and backup files are saved straight to your device. This repository only holds the app's code.

MP3 encoding uses the bundled LAME port in `vendor/` (LGPL, see `vendor/LAME-LICENSE.txt`).
