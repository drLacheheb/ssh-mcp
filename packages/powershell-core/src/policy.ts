export const ALLOWED_READ_ONLY_VERBS: ReadonlySet<string> = new Set([
  'get',
  'test',
  'measure',
  'select',
  'where',
  'sort',
  'group',
  'format',
  'find',
  'search',
  'compare',
  'convertto',
  'convertfrom',
  'resolve',
  'show',
  'split',
  'join'
])

export const ALLOWED_EXTRA_CMDLETS: ReadonlySet<string> = new Set([
  'foreach-object',
  'write-output',
  'out-string',
  'out-null',
  'select',
  'where',
  '?',
  'sort',
  'group',
  'measure',
  'ft',
  'fl',
  'fw',
  'foreach',
  '%',
  'sls',
  'gm',
  'ls',
  'dir',
  'gci',
  'cat',
  'gc',
  'type',
  'ps',
  'gps',
  'gsv',
  'pwd',
  'gl',
  'echo',
  'write',
  'gi',
  'gp',
  'gv',
  'gcm',
  'gal',
  'gwmi',
  'gcim',
  'diff',
  'compare'
])

export const ALLOWED_READ_ONLY_APPS: ReadonlySet<string> = new Set([
  'netstat',
  'hostname',
  'whoami',
  'systeminfo',
  'quser',
  'query',
  'omreport'
])

export const ALLOWED_SC_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'query',
  'queryex',
  'qc',
  'qfailure',
  'sdshow'
])

export const ALLOWED_NET_SUBCOMMANDS: ReadonlySet<string> = new Set(['user', 'localgroup'])

export const ALLOWED_IPCONFIG_FLAGS: ReadonlySet<string> = new Set([
  '/all',
  '/displaydns',
  '/allcompartments'
])

export const ALLOWED_PURE_METHODS: ReadonlySet<string> = new Set([
  'round',
  'floor',
  'ceiling',
  'min',
  'max',
  'abs',
  'trim',
  'trimstart',
  'trimend',
  'tolower',
  'toupper',
  'substring',
  'split',
  'replace',
  'startswith',
  'endswith',
  'contains',
  'indexof',
  'equals',
  'tostring',
  'gettype',
  'padleft',
  'padright',
  'compareto',
  'adddays',
  'addhours',
  'addminutes',
  'addseconds',
  'containskey',
  'matches',
  'format'
])

export const ALLOWED_STATIC_TYPES: ReadonlySet<string> = new Set([
  'math',
  'system.math',
  'datetime',
  'system.datetime',
  'timespan',
  'system.timespan',
  'convert',
  'system.convert',
  'guid',
  'system.guid',
  'version',
  'system.version',
  'string',
  'system.string'
])

export const BLOCKED_AST_NODES: ReadonlyMap<string, string> = new Map([
  [
    'using_statement',
    'using directives (namespace/module/assembly) are blocked in read-only mode.'
  ],
  ['requires_statement', '#Requires directives are blocked in read-only mode.'],
  ['command_invocation_operator', 'Call and dot-source operators (& / .) are blocked.'],
  ['function_statement', 'Defining functions is blocked in read-only mode.'],
  ['filter_statement', 'Defining filters is blocked in read-only mode.'],
  ['workflow_statement', 'Defining workflows is blocked in read-only mode.'],
  ['class_statement', 'Defining classes is blocked in read-only mode.'],
  ['enum_statement', 'Defining enums is blocked in read-only mode.'],
  ['trap_statement', 'Trap handlers are blocked in read-only mode.']
])
