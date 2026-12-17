# left-trim

Tiny helpers for trimming leading whitespace.

```js
const { ltrim, ltrimLines } = require('left-trim');
ltrim('  hi');          // 'hi'
ltrimLines('  a\n  b');  // 'a\nb'
```
