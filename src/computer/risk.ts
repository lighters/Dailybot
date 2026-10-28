import { basename, dirname, isAbsolute, normalize, resolve } from 'node:path';

/**
 * Best-effort reminders, not a security boundary: commands are scanned, not parsed (that is R6-04).
 * A match only forces a confirmation card even in "always allow" mode; every command is still recorded.
 */
export interface RiskPaths {
  home: string;
  dataDir: string;
  updatesDir: string;
  /**
   * Where this host, the other Dailybot hosts on this Mac and the Vite dev server listen. Their API trusts a request
   * from loopback, so a command may never reach these ports through the loopback allowance.
   */
  hostPorts: readonly number[];
}

interface Segment {
  words: string[];
  redirects: string[];
  /** The shell can expand an unquoted wildcard before curl reads its --noproxy argument. */
  unquotedGlob: boolean;
}

interface Rule {
  reason: string;
  matches(segment: Segment, context: RuleContext): boolean;
}

/** What the network check knows about the whole command line, beyond the segment it looks at. */
interface NetworkContext {
  paths: RiskPaths;
  /** The command line sets a proxy or a curl / wget configuration somewhere (see ROUTING_SETTING, ROUTING_FILES). */
  routed: boolean;
  /** The raw command line expands something ($(…), ${…}, $'…', backticks): its URLs may not be what it shows. */
  expands: boolean;
}

interface RuleContext {
  paths: RiskPaths;
  text: string;
  /** Where the command runs; relative words resolve against it. */
  cwd: string;
}

/** The absolute path a word names, without a trailing slash, as the command would see it from `cwd`. */
function locate(word: string, cwd: string): string {
  const absolute = normalize(isAbsolute(word) ? word : resolve(cwd, word));
  return absolute.length > 1 ? absolute.replace(/\/+$/u, '') : absolute;
}

const WRAPPERS = new Set(['env', 'command', 'exec', 'nohup', 'time', 'builtin', 'arch', 'nice', 'caffeinate']);
const ADMIN_COMMANDS = new Set(['sudo', 'su', 'doas', 'pkexec']);
const SYSTEM_COMMANDS = new Set(['launchctl', 'csrutil', 'diskutil', 'dscl', 'spctl', 'systemsetup', 'osascript']);
const WRITE_COMMANDS = new Set(['rm', 'mv', 'cp', 'chmod', 'chown', 'ln', 'tee', 'dd', 'truncate']);
const NETWORK_COMMANDS = new Set(['nc', 'ncat', 'socat', 'telnet', 'ftp', 'sftp']);
const COPY_COMMANDS = new Set(['scp', 'rsync']);
const WRITABLE_OUTSIDE_HOME = ['/tmp', '/private/tmp', '/opt/homebrew', '/usr/local', '/dev/null'];
const HOME_SECRET_PATHS = [
  '.ssh',
  '.gnupg',
  '.aws',
  '.config/gh',
  '.netrc',
  'Library/Keychains',
  'Library/Cookies',
  'Library/Safari',
  'Library/Application Support/Google/Chrome',
  'Library/Application Support/Firefox',
  'Library/Application Support/Microsoft Edge',
  'Library/Application Support/BraveSoftware',
];
/**
 * Where Dailybot keeps its data, relative to the home directory: the service install, and the development host when
 * started from the home directory. This host's own data dir is added at the check.
 */
const DAILYBOT_HOME_PATHS = ['.dailybot', 'Library/Application Support/Dailybot'];
const UPLOAD_FLAG = /^(-d|--data|--json|-F|--form|-T|--upload-file|--post-data|--post-file)/u;
/** curl's -X / --request and wget's --method, with the method attached or as the next word. */
const UPLOAD_METHOD = /^(-X|--request|--method)=?(POST|PUT|PATCH|DELETE)?$/u;
/** Methods that change data on the other end, as a POST does. */
const WRITE_METHOD = /POST|PUT|PATCH|DELETE/u;
const REMOTE_TARGET = /^[^\s/:]+:/u;
const DOWNLOAD_AND_RUN = /\b(curl|wget)\b[^;&\n]*\|\s*(sudo\s+)?(sh|bash|zsh|python[0-9.]*|node|perl|ruby)\b/u;
/** Package-manager subcommands that change what is installed on this Mac; their other subcommands only read. */
const PACKAGE_INSTALL_SUBCOMMANDS: Record<string, readonly string[]> = {
  brew: ['install', 'reinstall', 'upgrade', 'uninstall', 'remove', 'rm'],
  pip: ['install', 'uninstall'],
  gem: ['install', 'uninstall'],
  cargo: ['install', 'uninstall'],
};
/** JavaScript package managers install into the project unless asked for a global install. */
const GLOBAL_JS_INSTALL_SUBCOMMANDS: Record<string, readonly string[]> = {
  npm: ['install', 'i', 'add', 'update', 'up', 'uninstall', 'un', 'unlink', 'remove', 'rm', 'r'],
  pnpm: ['add', 'install', 'i', 'update', 'up', 'remove', 'rm', 'uninstall', 'un'],
};
const GLOBAL_JS_FLAGS = ['-g', '--global', '--location=global'];
const GLOBAL_JS_LOCATION = ['--location', 'global'];
const YARN_GLOBAL_SUBCOMMANDS = ['add', 'remove'];
const PIP_COMMAND = /^pip[0-9.]*$/u;
const PYTHON_COMMAND = /^python[0-9.]*$/u;
/** Commands whose only purpose is talking to another host, so any invocation reaches the network. */
const NETWORK_CLIENTS = new Set([
  ...NETWORK_COMMANDS, 'ssh', 'ping', 'ping6', 'dig', 'nslookup', 'host', 'traceroute', 'whois',
]);
/**
 * Ping given only loopback hosts stays on this Mac. Raw-socket clients (nc, telnet) do not get this: a local proxy
 * (Clash, Surge) on a loopback port forwards them anywhere.
 */
const LOOPBACK_PINGS = new Set(['ping', 'ping6']);
/**
 * A URL or host naming this Mac itself (127.0.0.0/8, localhost, ::1), capturing the scheme and port. Nothing may
 * follow the host but a port or a path, so "localhost.x.io" and "localhost@x.io" are other hosts.
 */
const LOOPBACK = /^(?:([a-z][a-z0-9+.-]*):\/\/)?(?:localhost|127(?:\.\d{1,3}){3}|\[::1\]|::1)(?::(\d+))?(?:[/?#]|$)/iu;
const NUMBER = /^\d+$/u;
const HTTP_PORT = 80;
const HTTPS_PORT = 443;
/**
 * The only options a curl to a loopback address may use to keep the allowance: none sends the request through
 * another host, follows a redirect or reads options or URLs from a file. Short flags may be combined only from
 * CURL_FLAGS; a valued option takes the next word, never an attached value. wget gets no allowance: it follows
 * redirects by default.
 */
const CURL_FLAGS = 'sSfiIvk';
const CURL_VALUED = 'XHdowm';
const CURL_LONG = ['--silent', '--show-error', '--fail', '--include', '--head', '--verbose', '--insecure'];
const CURL_LONG_VALUED = ['--request', '--header', '--data', '--data-raw', '--json', '--output', '--write-out', '--max-time'];
/** curl skips its config file only when this is its first argument (man curl, -q / --disable). */
const CURL_NO_CONFIG = ['-q', '--disable'];
/** A login profile can set a proxy even when the parent process did not inherit one. */
const CURL_NO_PROXY = '--noproxy';
const HEADER_OPTIONS = ['-H', '--header'];
/** A Host header names another site to a local proxy or virtual host. */
const HOST_HEADER = /^\s*host\s*:/iu;
const METHOD_OPTIONS = ['-X', '--request'];
const LOOPBACK_METHOD = /^(?:GET|POST|PUT|HEAD)$/u;
/** Settings and files that send curl or wget through another host, or give them options of their own. */
const ROUTING_SETTING = /^(?:[a-z_]*_proxy|curl_home|wgetrc)=/iu;
const ROUTING_FILES = new Set(['.curlrc', '_curlrc', '.wgetrc']);
/** Any shell expansion in the raw command line; the scanner sees the unexpanded words. */
const EXPANSION = /[$`]/u;
/**
 * A glob the shell may expand to a file named like another host ("http:/127.0.0.1.evil.com" for
 * "http://127.0.0.1?evil.com/"). The scan does not keep quoting, so a quoted query string loses the allowance too.
 */
const GLOB = /[?*[]/u;
const GIT_VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']);
/** Git subcommands that always talk to a remote; a clone does only when its source is not a local path. */
const GIT_REMOTE_SUBCOMMANDS = ['fetch', 'pull', 'push', 'ls-remote'];
/** `git <subcommand> <action>` pairs that fetch: submodules and large files come from their remotes. */
const GIT_REMOTE_ACTIONS = new Map<string, readonly string[]>([
  ['remote', ['update']],
  ['submodule', ['update']],
  ['lfs', ['pull', 'fetch']],
]);
const PIP_NETWORK_SUBCOMMANDS = ['install', 'download'];
/** --no-index disables registry lookup, while direct URLs and remote wheel / requirements sources still download. */
const PIP_REMOTE_SOURCE = /(?:^|[=@\s]|^-[frc])(?!file:)[a-z][a-z0-9+.-]*:\/\//iu;
/**
 * JavaScript package-manager subcommands that download from the registry. `pnpm exec` and `yarn exec` only run a
 * binary the project already has; `npm exec` downloads one, like npx.
 */
const JS_NETWORK_SUBCOMMANDS = new Map<string, readonly string[]>([
  ['npm', ['install', 'i', 'ci', 'add', 'exec']],
  ['pnpm', ['install', 'i', 'add', 'dlx']],
  ['yarn', ['install', 'add', 'dlx']],
]);
/** They download the package they are asked to run unless it happens to be installed already. */
const PACKAGE_RUNNERS = new Set(['npx', 'pnpx', 'uvx', 'bunx']);
const DOWNLOADERS = new Set(['curl', 'wget']);
/** Short options of curl and wget that take the next word as their value, so that word is never the URL. */
const DOWNLOADER_VALUE_FLAGS: Record<string, string> = {
  curl: 'AbcCdDeEFHKmoPQrtTuUwxXyYz',
  wget: 'aABDeiIlLoOPQRtTUwX',
};
const REMOTE_URL = /^(?!file:)[a-z][a-z0-9+.-]*:\/\//iu;
const BARE_HOST = /^(?:(?:[a-z0-9-]+\.)+[a-z]{2,}|\d{1,3}(?:\.\d{1,3}){3}|localhost)(?::\d+)?(?:\/|$)/iu;
/** A word ending like a local file is an output name, not a host, when it has no path either. */
const FILE_EXTENSION =
  /\.(?:html?|txt|json|xml|csv|md|pdf|zip|tar|gz|tgz|log|sh|py|m?js|cjs|ts|ya?ml|toml|ini|conf|sql|sqlite|png|jpe?g|gif|svg)$/iu;
const INTERPRETERS = /^(?:python[0-9.]*|node|perl|ruby|php)$/u;
/** Modules and calls that open a connection from inline interpreter code. */
const NETWORK_CODE = new RegExp(
  [
    // "requests" and "socket" are everyday words too ("print('3 requests done')"); only their use as a module counts,
    // including by name in a string (`__import__("requests")`, `require "socket"`).
    'urllib', '\\b(?:import|from)\\s+requests\\b', '\\brequests\\.\\w', 'http\\.client', 'httpx', 'aiohttp',
    '\\b(?:import|from)\\s+socket\\b', '\\bsocket\\.\\w', `['"](?:socket|requests)['"]`, 'ftplib', 'smtplib',
    '\\bfetch\\s*\\(', `['"](?:node:)?(?:https?|net|tls|dgram)['"]`, 'axios', 'undici',
    'LWP', 'Net::', 'HTTP::Tiny', 'IO::Socket',
    'open-uri', 'URI\\.open',
    `file_get_contents\\(\\s*['"](?:https?|ftp):`, 'curl_init', 'fsockopen',
  ].join('|'),
  'u'
);
const OPENSSL_NETWORK_SUBCOMMANDS = ['s_client', 's_time'];
/** Their arguments are another command line, scanned again. */
const INLINE_SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'eval']);

// Compared in lower case: the default macOS file system does not distinguish case, so a path check may not either.
function inside(path: string, root: string): boolean {
  const clean = normalize(path).toLowerCase();
  const base = root.toLowerCase();
  return clean === base || clean.startsWith(`${base}/`);
}

function commandName(segment: Segment): { name: string; args: string[] } {
  const words = segment.words;
  let index = 0;
  while (index < words.length) {
    const word = words[index];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(word) || WRAPPERS.has(word)) index++;
    else if (index > 0 && WRAPPERS.has(words[index - 1]) && word.startsWith('-')) index++;
    else break;
  }
  return { name: basename(words[index] ?? ''), args: words.slice(index + 1) };
}

function installsSoftware(segment: Segment): boolean {
  const { name, args } = commandName(segment);
  const subcommand = (from: number) => args.slice(from).find(arg => !arg.startsWith('-')) ?? '';
  if (PYTHON_COMMAND.test(name) && args[0] === '-m' && args[1] === 'pip') {
    return PACKAGE_INSTALL_SUBCOMMANDS.pip.includes(subcommand(2));
  }
  if (PIP_COMMAND.test(name)) return PACKAGE_INSTALL_SUBCOMMANDS.pip.includes(subcommand(0));
  if (name === 'yarn') return args[0] === 'global' && YARN_GLOBAL_SUBCOMMANDS.includes(subcommand(1));
  const globalJs = GLOBAL_JS_INSTALL_SUBCOMMANDS[name];
  if (globalJs) {
    const global = args.some(
      (arg, i) => GLOBAL_JS_FLAGS.includes(arg) || (arg === GLOBAL_JS_LOCATION[0] && args[i + 1] === GLOBAL_JS_LOCATION[1])
    );
    return global && globalJs.includes(subcommand(0));
  }
  return PACKAGE_INSTALL_SUBCOMMANDS[name]?.includes(subcommand(0)) ?? false;
}

/** The words of a curl or wget command that could be its URL: not options, and not the value of an option. */
function downloaderTargets(name: string, args: string[]): string[] {
  const valueFlags = DOWNLOADER_VALUE_FLAGS[name] ?? '';
  const targets: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith('-')) targets.push(arg);
    else if (/^-[A-Za-z]$/u.test(arg) && valueFlags.includes(arg[1])) i++;
  }
  return targets;
}

function namesRemoteHost(word: string): boolean {
  if (REMOTE_URL.test(word)) return true;
  return BARE_HOST.test(word) && !(FILE_EXTENSION.test(word) && !word.includes('/'));
}

/** Every host a ping is given is this Mac, and it is given one; anything else could be another host. */
function pingsOnlyLoopback(args: string[]): boolean {
  const words = args.filter(arg => !arg.startsWith('-'));
  return words.some(word => LOOPBACK.test(word)) && words.every(word => LOOPBACK.test(word) || NUMBER.test(word));
}

/** The URLs of a curl -q that uses nothing but the CURL_* options, or undefined when it uses anything else. */
function plainCurlUrls(args: string[]): string[] | undefined {
  // A config file an earlier command wrote (~/.curlrc) could add a proxy; only -q first makes curl ignore it.
  if (!CURL_NO_CONFIG.includes(args[0] ?? '')) return;
  const urls: string[] = [];
  let bypassesProxy = false;
  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (arg === CURL_NO_PROXY) {
      if (args[++i] !== '*') return;
      bypassesProxy = true;
      continue;
    }
    if (!arg.startsWith('-')) {
      urls.push(arg);
      continue;
    }
    const letters = arg.slice(1);
    const long = arg.startsWith('--');
    const flag = long ? CURL_LONG.includes(arg) : [...letters].every(letter => CURL_FLAGS.includes(letter));
    if (flag && letters.length > 0) continue;
    const valued = long ? CURL_LONG_VALUED.includes(arg) : letters.length === 1 && CURL_VALUED.includes(letters);
    if (!valued) return;
    const value = args[++i];
    if (value === undefined || (METHOD_OPTIONS.includes(arg) && !LOOPBACK_METHOD.test(value))) return;
    if (HEADER_OPTIONS.includes(arg) && HOST_HEADER.test(value)) return;
  }
  return bypassesProxy ? urls : undefined;
}

/** An http(s) URL or host on this Mac, on a port none of Dailybot's own hosts listens on. */
function otherLocalService(url: string, hostPorts: readonly number[]): boolean {
  if (GLOB.test(url)) return false;
  const match = LOOPBACK.exec(url);
  const scheme = match?.[1]?.toLowerCase();
  if (!match || (scheme !== undefined && scheme !== 'http' && scheme !== 'https')) return false;
  const port = match[2] ? Number(match[2]) : scheme === 'https' ? HTTPS_PORT : HTTP_PORT;
  return !hostPorts.includes(port);
}

/** `--url=…` and other attached values may name the host the request goes to. */
const attachedValue = (arg: string) => (arg.startsWith('--') && arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : arg);

function downloaderReaches(name: string, args: string[], context: NetworkContext, unquotedGlob: boolean): boolean {
  // An expanded word ($'…', $(…)) hides its host from the scan, so any target at all may be another host.
  if (context.expands && downloaderTargets(name, args).length) return true;
  const urls = context.routed || unquotedGlob || name !== 'curl' ? undefined : plainCurlUrls(args);
  if (urls?.length && urls.every(url => otherLocalService(url, context.paths.hostPorts))) return false;
  const hosts = [...downloaderTargets(name, args), ...args.filter(arg => arg.startsWith('--')).map(attachedValue)];
  return hosts.some(namesRemoteHost);
}

/** A proxy or curl / wget configuration set anywhere in the command line, by a setting or by writing its file. */
function routesDownloads(segments: Segment[]): boolean {
  return segments.some(segment => segment.words.some(word => ROUTING_SETTING.test(word))
    || [...segment.words, ...segment.redirects].some(word => ROUTING_FILES.has(basename(word))));
}

function gitReaches(args: string[]): boolean {
  let index = 0;
  while (index < args.length && args[index].startsWith('-')) index += GIT_VALUE_OPTIONS.has(args[index]) ? 2 : 1;
  const [subcommand = '', ...rest] = args.slice(index);
  if (GIT_REMOTE_SUBCOMMANDS.includes(subcommand)) return true;
  const actions = GIT_REMOTE_ACTIONS.get(subcommand);
  if (actions) return actions.includes(rest.find(arg => !arg.startsWith('-')) ?? '');
  if (subcommand !== 'clone') return false;
  return rest.some(arg => !arg.startsWith('-') && (namesRemoteHost(arg) || REMOTE_TARGET.test(arg)));
}

/** pip, or python -m pip, downloading from a registry or an explicit remote source. */
function pipReaches(name: string, args: string[]): boolean {
  const pipArgs = PYTHON_COMMAND.test(name) && args[0] === '-m' && args[1] === 'pip'
    ? args.slice(2)
    : PIP_COMMAND.test(name) ? args : undefined;
  if (!pipArgs || !PIP_NETWORK_SUBCOMMANDS.includes(pipArgs.find(arg => !arg.startsWith('-')) ?? '')) return false;
  return !pipArgs.includes('--no-index') || pipArgs.some(arg => PIP_REMOTE_SOURCE.test(arg));
}

function connectsToHost(segment: Segment, context: NetworkContext): boolean {
  const { name, args } = commandName(segment);
  if (LOOPBACK_PINGS.has(name)) return !pingsOnlyLoopback(args);
  if (NETWORK_CLIENTS.has(name)) return true;
  if (INLINE_SHELLS.has(name)) {
    const script = args.filter(arg => !arg.startsWith('-')).join(' ');
    const inner = scan(script, context.paths.home);
    const innerContext = { ...context, routed: context.routed || routesDownloads(inner) };
    return inner.some(part => connectsToHost(part, innerContext));
  }
  if (DOWNLOADERS.has(name)) return downloaderReaches(name, args, context, segment.unquotedGlob);
  if (COPY_COMMANDS.has(name)) return args.some(arg => !arg.startsWith('-') && (REMOTE_TARGET.test(arg) || REMOTE_URL.test(arg)));
  if (name === 'openssl') return OPENSSL_NETWORK_SUBCOMMANDS.includes(args[0] ?? '');
  if (name === 'git') return gitReaches(args);
  if (PACKAGE_RUNNERS.has(name)) return args.some(arg => !arg.startsWith('-'));
  const jsNetwork = JS_NETWORK_SUBCOMMANDS.get(name);
  if (jsNetwork) return jsNetwork.includes(args.find(arg => !arg.startsWith('-')) ?? '');
  if (pipReaches(name, args)) return true;
  if (INTERPRETERS.test(name)) return NETWORK_CODE.test(args.join(' '));
  return false;
}

function writesOutsideHome(path: string, home: string): boolean {
  if (!isAbsolute(path)) return false;
  return !inside(path, home) && !WRITABLE_OUTSIDE_HOME.some(root => inside(path, root));
}

const RULES: readonly Rule[] = [
  {
    reason: '需要管理员权限',
    matches: segment => ADMIN_COMMANDS.has(commandName(segment).name),
  },
  {
    reason: '会修改系统设置或控制其他应用',
    matches: segment => {
      const { name, args } = commandName(segment);
      return SYSTEM_COMMANDS.has(name) || (name === 'defaults' && ['write', 'delete'].includes(args[0] ?? ''));
    },
  },
  {
    reason: '会读取或修改凭据',
    matches: (segment, { paths, cwd }) => {
      if (commandName(segment).name === 'security') return true;
      const secrets = [...HOME_SECRET_PATHS.map(path => `${paths.home}/${path}`), paths.dataDir, paths.updatesDir];
      const words = [...segment.words, ...segment.redirects].flatMap(word => [word, locate(word, cwd)]);
      return words.some(word => secrets.some(secret => word.toLowerCase().includes(secret.toLowerCase())));
    },
  },
  {
    reason: '可能删除大量文件',
    matches: (segment, { paths, cwd }) => {
      const { name, args } = commandName(segment);
      if (name !== 'rm') return false;
      const forceful = args.some(arg => /^-[^-]*[rRf]/u.test(arg) || arg === '--recursive' || arg === '--force');
      const broad = (target: string) => {
        const path = locate(target, cwd);
        return target === '*' || path === '/' || path === paths.home || dirname(path) === paths.home;
      };
      return forceful && args.filter(arg => !arg.startsWith('-')).some(broad);
    },
  },
  {
    reason: '会写入主目录以外的位置',
    matches: (segment, { paths, cwd }) => {
      const { name, args } = commandName(segment);
      const targets = WRITE_COMMANDS.has(name) ? args.filter(arg => !arg.startsWith('-')) : [];
      return [...targets, ...segment.redirects].some(path => writesOutsideHome(locate(path, cwd), paths.home));
    },
  },
  {
    reason: '可能把本机数据发到网络',
    matches: segment => {
      const { name, args } = commandName(segment);
      if (NETWORK_COMMANDS.has(name)) return true;
      if (COPY_COMMANDS.has(name)) return args.some(arg => !arg.startsWith('-') && REMOTE_TARGET.test(arg));
      if (name !== 'curl' && name !== 'wget') return false;
      return args.some((arg, i) => UPLOAD_FLAG.test(arg) || (UPLOAD_METHOD.test(arg) && WRITE_METHOD.test(arg + (args[i + 1] ?? ''))));
    },
  },
  {
    reason: '会直接运行网上下载的脚本',
    matches: (_segment, { text }) => DOWNLOAD_AND_RUN.test(text),
  },
  {
    reason: '会在这台电脑上安装或卸载软件',
    matches: segment => installsSoftware(segment),
  },
];

/** Splits a command line into simple commands, including those inside `$(…)` and backticks. */
function scan(text: string, home: string): Segment[] {
  const segments: Segment[] = [];
  let current: Segment = { words: [], redirects: [], unquotedGlob: false };
  let word = '';
  let started = false;
  let redirect = false;
  let quote: '' | "'" | '"' = '';

  const endWord = () => {
    if (started) {
      const value = word === '~' ? home : word.startsWith('~/') ? `${home}${word.slice(1)}` : word;
      (redirect ? current.redirects : current.words).push(value);
      redirect = false;
    }
    word = '';
    started = false;
  };
  const endSegment = () => {
    endWord();
    if (current.words.length || current.redirects.length) segments.push(current);
    current = { words: [], redirects: [], unquotedGlob: false };
  };
  const nested = (start: number, open: string, close: string): number => {
    let depth = 1;
    let index = start;
    while (index < text.length && depth > 0) {
      if (text[index] === open && open !== close) depth++;
      else if (text[index] === close) depth--;
      index++;
    }
    segments.push(...scan(text.slice(start, index - 1), home));
    return index;
  };

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quote === "'") {
      if (char === "'") quote = '';
      else word += char;
      continue;
    }
    if (char === '\\' && i + 1 < text.length) {
      word += text[++i];
      started = true;
      continue;
    }
    if (char === '$' && text[i + 1] === '(') {
      i = nested(i + 2, '(', ')') - 1;
      started = true;
      continue;
    }
    if (char === '`') {
      i = nested(i + 1, '`', '`') - 1;
      started = true;
      continue;
    }
    if (quote === '"') {
      if (char === '"') quote = '';
      else word += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      started = true;
    } else if (char === '>') {
      if (/^\d+$/u.test(word)) {
        word = '';
        started = false;
      }
      endWord();
      redirect = true;
      if (text[i + 1] === '>') i++;
      if (text[i + 1] === '&') i++;
    } else if (char === '&' && text[i + 1] === '>') {
      endWord();
    } else if (char === ';' || char === '\n' || char === '|' || char === '&') {
      endSegment();
    } else if (/\s/u.test(char)) {
      endWord();
    } else {
      if (GLOB.test(char)) current.unquotedGlob = true;
      word += char;
      started = true;
    }
  }
  endSegment();
  return segments;
}

function expandHome(command: string, home: string): string {
  return command.replace(/\$\{HOME\}|\$HOME\b/gu, home);
}

/** The reason a command must be confirmed even in "always allow" mode, or undefined. */
export function flagCommand(command: string, paths: RiskPaths, cwd = paths.home): string | undefined {
  const text = expandHome(command, paths.home);
  const segments = scan(text, paths.home);
  const context: RuleContext = { paths, text, cwd };
  return RULES.find(rule => segments.some(segment => rule.matches(segment, context)))?.reason;
}

/**
 * Whether the command talks to another host: a network client, curl/wget with a URL or host, a remote copy, a git
 * clone/fetch/pull/push, pip install, npx, or inline interpreter code that imports a network module. Two loopback
 * cases stay on this Mac: a ping of loopback hosts, and a plain curl -q (CURL_* options only, no Host header, no
 * proxy or configuration set in the command line, no expansion) whose every URL is an http(s) service on loopback
 * other than Dailybot's own (`hostPorts`). Like the rules above this scans rather than parses, so it catches the plain
 * ways a model asks for a web page (issue #70), not a deliberately disguised one; an assistant whose web capability is
 * off is refused these outright instead of being asked.
 */
export function reachesNetwork(command: string, paths: RiskPaths): boolean {
  const segments = scan(expandHome(command, paths.home), paths.home);
  const context: NetworkContext = { paths, routed: routesDownloads(segments), expands: EXPANSION.test(command) };
  return segments.some(segment => connectsToHost(segment, context));
}

/**
 * Whether a word of the command names Dailybot's own data directory, as this host keeps it or as a default install
 * would. A refusal rather than a confirmation: skills, library and credentials are managed in the settings, never by
 * a command the model runs. Only whole words are resolved, so a path inside `--flag=…` or after a `cd` is not seen.
 */
export function touchesProtectedPath(command: string, paths: RiskPaths, cwd = paths.home): boolean {
  const roots = [paths.dataDir, ...DAILYBOT_HOME_PATHS.map(path => `${paths.home}/${path}`)];
  return scan(expandHome(command, paths.home), paths.home).some(segment =>
    [...segment.words, ...segment.redirects].some(word => roots.some(root => inside(locate(word, cwd), root)))
  );
}
