export const ALLOWED_READ_ONLY_COMMANDS: ReadonlySet<string> = new Set([
  'ls',
  'll',
  'la',
  'dir',
  'stat',
  'file',
  'readlink',
  'realpath',
  'basename',
  'dirname',
  'pwd',
  'cat',
  'tac',
  'nl',
  'head',
  'wc',
  'grep',
  'egrep',
  'fgrep',
  'zcat',
  'zgrep',
  'uniq',
  'cut',
  'tr',
  'paste',
  'join',
  'comm',
  'diff',
  'cmp',
  'jq',
  'column',
  'rev',
  'fold',
  'fmt',
  'strings',
  'hexdump',
  'od',
  'md5sum',
  'sha1sum',
  'sha256sum',
  'sha512sum',
  'cksum',
  'base64',
  'echo',
  'true',
  'false',
  'test',
  '[',
  'seq',
  'cal',
  'printenv',
  'id',
  'whoami',
  'who',
  'w',
  'last',
  'lastlog',
  'groups',
  'uname',
  'uptime',
  'free',
  'df',
  'du',
  'lsblk',
  'lscpu',
  'lsmem',
  'lspci',
  'lsusb',
  'lshw',
  'lsmod',
  'lsns',
  'lsof',
  'findmnt',
  'ps',
  'pgrep',
  'pidof',
  'pstree',
  'nproc',
  'getconf',
  'ss',
  'netstat',
  'dig',
  'nslookup',
  'host',
  'whois',
  'traceroute',
  'tracepath',
  'which',
  'type',
  'locale',
  'lsb_release',
  'getent',
  'lsattr'
])

export const ALLOWED_SYSTEMCTL_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'status',
  'is-active',
  'is-enabled',
  'is-failed',
  'is-system-running',
  'list-units',
  'list-unit-files',
  'list-timers',
  'list-sockets',
  'list-dependencies',
  'show',
  'cat',
  'get-default'
])

export const ALLOWED_DOCKER_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'ps',
  'logs',
  'inspect',
  'stats',
  'images',
  'info',
  'version',
  'top',
  'port',
  'diff',
  'history'
])

export const ALLOWED_DOCKER_GROUP_SUBCOMMANDS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['compose', new Set(['ps', 'logs', 'config', 'ls', 'top', 'images', 'version'])],
  ['container', new Set(['ls', 'logs', 'inspect', 'stats', 'top', 'port', 'diff'])],
  ['image', new Set(['ls', 'inspect', 'history'])],
  ['network', new Set(['ls', 'inspect'])],
  ['volume', new Set(['ls', 'inspect'])],
  ['system', new Set(['df', 'info'])]
])

export const ALLOWED_TAILSCALE_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'status',
  'ip',
  'version',
  'netcheck',
  'ping',
  'whois',
  'dns',
  'metrics'
])

export const ALLOWED_GIT_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'status',
  'log',
  'diff',
  'show',
  'rev-parse',
  'describe',
  'ls-files',
  'shortlog'
])

export const BLOCKED_FIND_FLAGS: ReadonlySet<string> = new Set([
  '-exec',
  '-execdir',
  '-ok',
  '-okdir',
  '-delete',
  '-fprint',
  '-fprint0',
  '-fprintf',
  '-fls'
])

export const BLOCKED_JOURNALCTL_FLAGS: ReadonlySet<string> = new Set([
  '-f',
  '--follow',
  '--vacuum-size',
  '--vacuum-time',
  '--vacuum-files',
  '--rotate',
  '--flush',
  '--relinquish-var',
  '--sync',
  '--setup-keys',
  '--update-catalog'
])

export const BLOCKED_IP_VERBS: ReadonlySet<string> = new Set([
  'add',
  'del',
  'delete',
  'set',
  'change',
  'replace',
  'flush',
  'append',
  'prepend',
  'save',
  'restore'
])

export const BLOCKED_CURL_FLAGS: ReadonlySet<string> = new Set([
  '-d',
  '--data',
  '--data-raw',
  '--data-binary',
  '--data-urlencode',
  '--data-ascii',
  '--json',
  '-F',
  '--form',
  '--form-string',
  '-T',
  '--upload-file',
  '-o',
  '--output',
  '-O',
  '--remote-name',
  '--remote-name-all',
  '-K',
  '--config'
])

export const BLOCKED_ENV_ASSIGNMENTS: ReadonlySet<string> = new Set([
  'PATH',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'LD_AUDIT',
  'BASH_ENV',
  'ENV',
  'IFS',
  'PROMPT_COMMAND',
  'SHELLOPTS',
  'BASHOPTS',
  'CDPATH',
  'GLOBIGNORE'
])

export const BLOCKED_AST_NODES: ReadonlyMap<string, string> = new Map([
  ['function_definition', 'Defining shell functions is blocked in read-only mode.'],
  ['process_substitution', 'Process substitution (<(...) / >(...)) is blocked in read-only mode.'],
  ['heredoc_redirect', 'Here-documents (<<) are blocked in read-only mode.']
])
