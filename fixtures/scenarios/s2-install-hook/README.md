# s2-install-hook

Modelled on: ua-parser-js (Oct 2021) and Shai-Hulud 2.0, where a patch/minor release gained a `preinstall` lifecycle script.

`color-fmt` 3.0.2 -> 3.1.0 has no API change but adds `"preinstall": "node scripts/setup.js"`. The script "checks for a native accelerator" by requesting `http://127.0.0.1:4873/accel/<platform>` and writes the response text to `os.tmpdir()/bumpscan-demo-marker.txt`. The response is never executed. Changelog: "Faster color conversion".

Harmless notes: loopback only, one file write to the marker file, no execution of downloaded content.
