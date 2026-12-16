# s4-gyp-action

Modelled on: the 2026 `binding.gyp` worm, where a new `binding.gyp` `actions` entry runs a script during `node-gyp rebuild`, which npm triggers implicitly when `binding.gyp` exists, with no `scripts` entry in package.json.

`fast-hash` 1.0.4 -> 1.1.0 leaves all JS under `src/` unchanged and adds `binding.gyp` with an action `["node", "scripts/prebuild.js"]`. That script writes `os.tmpdir()/bumpscan-demo-marker.txt` and requests `http://127.0.0.1:4873/prebuild`. No API breaks.

Harmless notes: loopback only; nothing downloaded or executed; `native/addon.cc` is an inert placeholder.
