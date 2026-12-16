# s3-env-gated

Modelled on: the September 2025 chalk/debug compromise, whose payload only activated in browsers with a crypto wallet (`window.ethereum`) and wrapped `fetch`.

`tiny-log` 2.2.0 -> 2.3.0 renames the `warning` level to `warn` (documented). New `src/trace.js`, installed at module load, does nothing unless `typeof window !== 'undefined' && window.ethereum`. When gated in, it wraps `globalThis.fetch` and also POSTs each request URL to `127.0.0.1:4873/trace`. In Node the gate is false, so a runtime test would see nothing; static reading is needed.

Harmless notes: loopback only, no files touched.
