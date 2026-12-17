import type { Ecosystem } from '../types.js';

const NPM_TOP = `react react-dom react-router react-router-dom react-native redux react-redux next nuxt vue vuex vue-router angular svelte preact
lodash underscore ramda moment dayjs date-fns luxon axios express koa fastify hapi body-parser cors helmet morgan cookie-parser
passport jsonwebtoken bcrypt bcryptjs dotenv chalk colors debug commander yargs minimist inquirer ora glob rimraf mkdirp
fs-extra semver uuid nanoid async bluebird rxjs request request-promise node-fetch cross-fetch got superagent ws socket.io
mongoose mongodb mysql mysql2 pg redis sequelize typeorm knex prisma sqlite3 webpack webpack-cli rollup vite esbuild parcel babel
typescript ts-node tslib eslint prettier jest mocha chai sinon cypress puppeteer playwright karma jasmine nodemon pm2 concurrently
tailwindcss postcss autoprefixer sass less styled-components emotion classnames prop-types immer zod yup joi ajv
cheerio jsdom marked handlebars ejs pug mustache nodemailer multer sharp jimp lodash-es core-js regenerator-runtime
left-pad is-odd is-even isarray inherits readable-stream safe-buffer string-width strip-ansi ansi-styles supports-color
tar archiver zlib iconv-lite yaml js-yaml xml2js qs query-string path-to-regexp http-proxy-middleware compression
body-parser-xml graphql apollo-server graphql-tag openai anthropic stripe aws-sdk firebase express-session cross-env husky
lint-staged winston pino bunyan lru-cache p-limit p-map execa shelljs which`.split(/\s+/);

const PYPI_TOP = `requests urllib3 numpy pandas scipy matplotlib seaborn scikit-learn tensorflow torch keras pillow opencv-python
django flask fastapi uvicorn gunicorn starlette pydantic sqlalchemy alembic psycopg2 psycopg2-binary pymysql redis celery
boto3 botocore awscli s3transfer setuptools wheel pip virtualenv pytest pytest-cov tox black flake8 pylint mypy isort
beautifulsoup4 lxml scrapy selenium httpx aiohttp certifi idna charset-normalizer chardet six python-dateutil pytz
pyyaml jinja2 markupsafe click colorama tqdm rich typer cryptography pyopenssl paramiko pyjwt jsonschema attrs
packaging typing-extensions importlib-metadata zipp more-itertools openai anthropic transformers tokenizers
google-api-python-client google-auth protobuf grpcio werkzeug itsdangerous sphinx docutils pygments ipython jupyter
notebook numba sympy networkx statsmodels xgboost lightgbm joblib regex tabulate toml tomli simplejson ujson orjson
python-dotenv coverage mock docker kubernetes pexpect psutil decorator wrapt cachetools`.split(/\s+/);

const NPM_SCOPED = `@babel/core @babel/preset-env @babel/cli @babel/runtime @testing-library/react @testing-library/jest-dom
@testing-library/dom @testing-library/user-event @angular/core @angular/cli @angular/common @nestjs/core @nestjs/common
@aws-sdk/client-s3 @mui/material @emotion/react @emotion/styled @reduxjs/toolkit @vue/cli @vue/compiler-sfc @sentry/node
@sentry/browser @octokit/rest @octokit/core @actions/core @actions/github @typescript-eslint/parser @storybook/react
@tanstack/react-query @prisma/client @nuxt/kit @svelte/kit @sveltejs/kit @playwright/test @vitejs/plugin-react @rollup/plugin-node-resolve`.split(/\s+/);
const SCOPED = new Set(NPM_SCOPED);
const SCOPES = new Set(NPM_SCOPED.map((x) => x.slice(0, x.indexOf('/'))));

const SETS: Record<string, Set<string>> = { npm: new Set(NPM_TOP), pypi: new Set(PYPI_TOP) };

/** Optimal-string-alignment (restricted Damerau-Levenshtein) distance. */
export function damerau(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

const DIGITS: Record<string, string> = { '0': 'o', '1': 'l' };
const sepless = (s: string) => s.replace(/[-_.]/g, '');
const stripAffix = (s: string) => s.replace(/^(js-|python-|py-)/, '').replace(/(\.js|-js|-py|\.py)$/, '');

/** Returns the popular package that `name` imitates, else undefined. */
export function typosquatOf(eco: Ecosystem, name: string): string | undefined {
  const set = SETS[eco === 'local' ? 'npm' : eco];
  if (!set) return undefined;
  let n = name.toLowerCase();
  if (eco === 'pypi') n = n.replace(/[_.]+/g, '-');
  if (set.has(n) || n.startsWith('@types/')) return undefined;
  if (eco !== 'pypi' && SCOPED.has(n)) return undefined;
  if (n.startsWith('@')) {
    // scoped names are compared only against popular scoped names, never against unscoped ones
    const scope = n.slice(0, n.indexOf('/'));
    const rest = n.slice(n.indexOf('/') + 1);
    if (SCOPES.has(scope)) return undefined;
    for (const top of SCOPED) {
      const ts = top.slice(0, top.indexOf('/'));
      if (top.slice(top.indexOf('/') + 1) === rest && ts.length >= 5 && damerau(scope, ts) === 1) return top;
    }
    // scope dropped from the name: @evil/lodash imitates lodash
    const b = n.slice(n.indexOf('/') + 1);
    return set.has(b) ? b : undefined;
  }
  const bare = n.startsWith('@') ? n.slice(n.indexOf('/') + 1) : n;
  // scope dropped from the name: @evil/lodash imitates lodash
  if (bare !== n && set.has(bare)) return bare;
  const forms = new Set<string>([bare]);
  for (const f of [...forms]) {
    forms.add(f.replace(/[01]/g, (c) => DIGITS[c]));
    forms.add(stripAffix(f));
  }
  // names with an added scope, e.g. "lodash" vs "@lodash/lodash" are covered above; popular scoped names
  // in the list would be matched by their full form here
  for (const top of set) {
    const topBare = stripAffix(top);
    for (const f of forms) {
      if (f.length < 3) continue;
      if (f === top && f !== n) return top; // digit trick or affix removed
      if (f === topBare && f !== n && topBare.length >= 3) return top; // affix added: lodash-js
      if (sepless(f) === sepless(top)) return top; // hyphen/underscore swapped, missing or added
      const dist = damerau(f, top);
      if (dist === 1 && top.length >= 4 && (f.length >= 5 || sepless(f) !== f || f !== bare)) return top;
      if (dist === 2 && top.length >= 8 && f.length >= 8) return top;
    }
  }
  return undefined;
}
