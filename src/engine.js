// Matching engine. No Node APIs here: the website runs this same file.

const WRAPPERS = { sudo: ['-u', '-g', '-h', '-p'], doas: ['-u'], command: [], time: [], nohup: [], env: ['-u'] };
const NO_CHANGE_FLAGS = ['--help', '--dry-run'];

/** Split a shell line into simple commands, each an argv array. `> file` becomes its own [">", file]. */
export function parse(line) {
  const commands = [];
  let argv = [];
  let redirects = [];
  let word = null;
  let redirect = null;
  const push = (s) => { word = (word ?? '') + s; };
  const endWord = () => {
    if (word === null) return;
    if (redirect === null) argv.push(word);
    else {
      if (redirect === '>' && !word.startsWith('/dev/')) redirects.push(['>', word]);
      redirect = null;
    }
    word = null;
  };
  const endCommand = () => {
    endWord();
    redirect = null;
    if (argv.length) commands.push(argv);
    commands.push(...redirects);
    argv = [];
    redirects = [];
  };

  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === "'") {
      const end = line.indexOf("'", i + 1);
      const stop = end === -1 ? line.length : end;
      push(line.slice(i + 1, stop));
      i = stop;
    } else if (c === '"') {
      push('');
      for (i++; i < line.length && line[i] !== '"'; i++) {
        if (line[i] === '\\' && '"\\$`'.includes(line[i + 1])) i++;
        push(line[i] ?? '');
      }
    } else if (c === '\\') {
      i++;
      if (i < line.length && line[i] !== '\n') push(line[i]);
    } else if (c === '$' && line[i + 1] === '(') {
      const start = i;
      let depth = 0;
      for (i++; i < line.length; i++) {
        if (line[i] === '(') depth++;
        else if (line[i] === ')' && --depth === 0) break;
      }
      push(line.slice(start, i + 1));
    } else if (c === '&' && line[i + 1] === '>') {
      endWord();
      redirect = line[i + 2] === '>' ? '>>' : '>';
      i += redirect.length;
    } else if (c === '>' || c === '<') {
      if (word !== null && /^\d$/.test(word)) word = null;
      endWord();
      let op = c;
      while (line[i + 1] === c) { op += c; i++; }
      if (line[i + 1] === '|') i++;
      if (line[i + 1] === '&') {
        // 2>&1 duplicates a descriptor and writes no new file
        i++;
        while (/[\d-]/.test(line[i + 1] ?? '')) i++;
      } else redirect = op;
    } else if (c === '&' || c === '|' || c === ';' || c === '\n') {
      endCommand();
    } else if (/\s/.test(c)) {
      endWord();
    } else push(c);
  }
  endCommand();
  return commands.map(unwrap).filter((a) => a.length);
}

/** Drop `FOO=bar`, `sudo -u x` and friends, and reduce /usr/bin/git to git. */
function unwrap(argv) {
  let a = [...argv];
  for (;;) {
    while (/^[A-Za-z_]\w*=/.test(a[0] ?? '')) a.shift();
    const valueFlags = WRAPPERS[a[0]];
    if (!valueFlags || a.length === 1) break;
    a.shift();
    while (a[0]?.startsWith('-')) if (valueFlags.includes(a.shift())) a.shift();
  }
  if (a.length) a[0] = a[0].split('/').pop() || a[0];
  return a;
}

function readArgs(args, before, anywhere) {
  const flags = new Set();
  const words = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') {
      flags.add('--');
      words.push(...args.slice(i + 1));
      break;
    }
    if (!a.startsWith('-') || a === '-') { words.push(a); continue; }
    const takesValue = (f) => anywhere.includes(f) || (!words.length && before.includes(f));
    const name = a.split('=')[0];
    flags.add(name);
    if (takesValue(a)) { i++; continue; }
    if (a.startsWith('--') || takesValue(a.slice(0, 2))) {
      if (!a.startsWith('--')) flags.add(a.slice(0, 2));
      continue;
    }
    for (const ch of name.slice(1)) flags.add(`-${ch}`); // -rf means -r -f
  }
  return { flags, words };
}

const hasFlag = (flags, spec) => spec.split('|').some((f) => flags.has(f));

function bind(specs, words) {
  const values = {};
  const variadic = specs.findIndex((s) => s.endsWith('...'));
  const after = variadic === -1 ? 0 : specs.length - variadic - 1;
  let rest = [...words];
  specs.forEach((spec, i) => {
    const take = i === variadic ? Math.max(0, rest.length - after) : 1;
    const got = rest.splice(0, take);
    if (got.length) values[spec.replace('...', '')] = got;
  });
  return values;
}

/** Quote for a POSIX shell, and drop control characters so output cannot drive the terminal. */
export function quote(s) {
  // eslint-disable-next-line no-control-regex
  const clean = s.replace(/[\x00-\x1f\x7f-\x9f]/g, '');
  // Globs stay quoted: a file really named "a*" must not turn into `rmdir a*`.
  return /^[\w@%+=:,./^-]+$/.test(clean) ? clean : `'${clean.replaceAll("'", `'\\''`)}'`;
}

const fill = (text, values) =>
  text.replace(/\{([a-z][a-z_]*)\}/g, (_, name) => values[name]?.map(quote).join(' ') ?? `<${name}>`);

function matchOne(argv, { recipes, tools }) {
  const tool = Object.keys(tools).find((t) => t === argv[0] || tools[t].aliases?.includes(argv[0])) ?? argv[0];
  const { before = [], anywhere = [] } = tools[tool]?.value_flags ?? {};
  let best = null;
  let harmless = false;
  for (const r of recipes) {
    const [name, ...sub] = r.command.split(' ');
    if (name !== tool) continue;
    const { flags, words } = readArgs(argv.slice(1), before, [...anywhere, ...(r.value_flags ?? [])]);
    if (NO_CHANGE_FLAGS.some((f) => flags.has(f))) { harmless = true; continue; }
    if (!sub.every((w, i) => words[i] === w)) continue;
    if (!(r.flags ?? []).every((f) => hasFlag(flags, f))) continue;
    if ((r.not_flags ?? []).some((f) => hasFlag(flags, f))) continue;
    if ((r.not_args ?? []).includes(words[sub.length])) continue;
    const score = sub.length * 10 + (r.flags?.length ?? 0);
    if (!best || score > best.score) best = { r, score, values: bind(r.args ?? [], words.slice(sub.length)) };
  }
  if (!best) return { argv, tool, recipe: null, harmless, related: recipes.filter((r) => r.command.split(' ')[0] === tool).map((r) => r.id) };
  const { r, values } = best;
  return {
    argv,
    tool,
    harmless: false,
    recipe: {
      id: r.id,
      what: r.what,
      undo: r.undo,
      proven: r.proven,
      steps: r.steps.map((s) => ({ ...s, run: fill(s.run, values) })),
      caveat: r.caveat,
      next_time: r.next_time,
      source: r.source,
    },
  };
}

/** Look up every command in a shell line. Undoing goes backwards, so the last command comes first. */
export function lookup(line, data) {
  return parse(line).map((argv) => matchOne(argv, data)).reverse();
}
