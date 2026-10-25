import { basename, dirname, isAbsolute, normalize, resolve } from 'node:path';

/**
 * Best-effort reminders, not a security boundary: commands are scanned, not parsed (that is R6-04).
 * A match only forces a confirmation card even in "always allow" mode; every command is still recorded.
 */
export interface RiskPaths {
  home: string;
  dataDir: string;
  updatesDir: string;
}

interface Segment {
  words: string[];
  redirects: string[];
}

interface Rule {
  reason: string;
  matches(segment: Segment, context: RuleContext): boolean;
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
const UPLOAD_FLAG = /^(-d|--data|-F|--form|-T|--upload-file|--post-data|--post-file)/u;
const UPLOAD_METHOD = /^(-X|--request)=?(POST|PUT)?$/u;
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
  'nc', 'ncat', 'socat', 'telnet', 'ftp', 'sftp', 'ssh', 'ping', 'ping6', 'dig', 'nslookup', 'host', 'traceroute', 'whois',
]);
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
    'urllib', '\\brequests\\b', 'http\\.client', 'httpx', 'aiohttp', '\\bsocket\\b', 'ftplib', 'smtplib',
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

function connectsToHost(segment: Segment, home: string): boolean {
  const { name, args } = commandName(segment);
  if (NETWORK_CLIENTS.has(name)) return true;
  if (INLINE_SHELLS.has(name)) {
    const script = args.filter(arg => !arg.startsWith('-')).join(' ');
    return scan(script, home).some(inner => connectsToHost(inner, home));
  }
  if (DOWNLOADERS.has(name)) return downloaderTargets(name, args).some(namesRemoteHost);
  if (COPY_COMMANDS.has(name)) return args.some(arg => !arg.startsWith('-') && (REMOTE_TARGET.test(arg) || REMOTE_URL.test(arg)));
  if (name === 'openssl') return OPENSSL_NETWORK_SUBCOMMANDS.includes(args[0] ?? '');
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
      return args.some((arg, i) => UPLOAD_FLAG.test(arg) || (UPLOAD_METHOD.test(arg) && /POST|PUT/u.test(arg + (args[i + 1] ?? ''))));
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
  let current: Segment = { words: [], redirects: [] };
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
    current = { words: [], redirects: [] };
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
 * Whether the command talks to another host: a network client, curl/wget with a URL or host, a remote copy, or inline
 * interpreter code that imports a network module. Like the rules above this scans rather than parses, so it catches
 * the plain ways a model asks for a web page (issue #70), not a deliberately disguised one; an assistant whose web
 * capability is off is refused these outright instead of being asked.
 */
export function reachesNetwork(command: string, paths: RiskPaths): boolean {
  return scan(expandHome(command, paths.home), paths.home).some(segment => connectsToHost(segment, paths.home));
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
