import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'
import { describe, expect, it } from 'vitest'

import { MAX_SCRIPT_CHARS, validatePowerShellReadOnly, validatePowerShellSyntax } from '../../src'

describe('powershell-core tree-sitter-pwsh AST validator', () => {
  it.each([
    "Get-Service W3SVC, Spooler | Where-Object { $_.Status -eq 'Running' } | ConvertTo-Json -Compress",
    '$os = Get-CimInstance Win32_OperatingSystem; [Math]::Round($os.FreePhysicalMemory / 1MB, 2)',
    'Import-Module WebAdministration; Get-Website | Select-Object Name, State',
    'Get-Content C:\\Logs\\app.log -Tail 20 | Select-String ERROR',
    "Test-Path 'C:\\App\\config.json'",
    'netstat -ano | Select-String LISTENING',
    'ipconfig /all',
    'ipconfig /displaydns',
    'sc.exe qc W3SVC',
    'appcmd.exe list site',
    'net localgroup Administrators',
    'Get-Process | Sort-Object CPU -Descending | Select-Object -First 10 ProcessName, Id',
    'Get-Service | where Status -eq Running | select Name, Status | sort Name | ft',
    "Get-Service | ? { $_.Status -eq 'Running' } | % { $_.Name }",
    '(Get-Service Spooler).ForEach({ $_.Name })',
    "(Get-Service).Where({ $_.Status -eq 'Running' }, 'First', 5)",
    '$i = 0; $i++',
    'Get-Service | ForEach-Object -Begin { $n = 0 } -Process { $_.Name } -End { $n }',
    'ls C:\\Logs | select -First 5',
    'cat C:\\App\\config.json | sls port',
    'ps | sort CPU -Descending | select -First 5',
    'Get-Service missing 2>$null',
    'Get-Service W3SVC 2>&1',
    'Get-Item C:\\App *>$null'
  ])('allows read-only PowerShell script: %s', async (script) => {
    await expect(validatePowerShellReadOnly(script)).resolves.toBe(script)
  })

  it.each([
    ['write cmdlet', 'Stop-Service Spooler'],
    ['write verb Set-*', 'Set-ItemProperty HKLM:\\Software\\Demo -Name X -Value 1'],
    ['Invoke-Expression', 'Invoke-Expression "Get-Date"'],
    ['short write alias kill', 'kill -Name notepad'],
    ['short write alias del', 'del C:\\temp\\a.txt'],
    ['short write alias iex', 'iex "Get-Date"'],
    ['file redirection', 'Get-Process > C:\\temp\\procs.txt'],
    ['stderr file redirection', 'Get-Process 2> C:\\temp\\err.txt'],
    ['Out-File write', 'Get-Process | Out-File C:\\temp\\procs.txt'],
    ['object mutating method', '(Get-Service Spooler).Stop()'],
    ['ForEach inner mutating method', '$svcs = Get-Service; $svcs.ForEach({ $_.Stop() })'],
    ['.ForEach string method invocation', '(Get-Service Spooler).ForEach("Stop")'],
    ['.Where string argument', '(Get-Service Spooler).Where("Stop")'],
    ['property post-increment', '$obj.Count++'],
    ['property pre-increment', '++$obj.Count'],
    ['scoped variable increment', '$global:count++'],
    ['ForEach-Object bare member invocation', 'Get-Service Spooler | ForEach-Object Stop'],
    ['% alias bare member invocation', 'Get-Service Spooler | % Stop'],
    ['ForEach-Object -MemberName bypass', 'Get-Service Spooler | ForEach-Object -MemberName Stop'],
    ['ForEach-Object dynamic member variable', 'Get-Service Spooler | ForEach-Object $action'],
    ['static IO.File call', "[IO.File]::Delete('C:\\temp\\a.txt')"],
    ['property mutation assignment', '$rule.Enabled = $false'],
    ['env drive assignment', "$env:PATH = 'C:\\custom'"],
    ['call operator &', '& $cmd'],
    ['dot-source operator', '. C:\\script.ps1'],
    ['backtick obfuscated cmdlet', 'Ge`t-Service Spooler'],
    ['using assembly directive', 'using assembly System.Web'],
    ['raw mutating exe taskkill', 'taskkill /IM notepad.exe /F'],
    ['bare sc alias (= Set-Content)', 'sc query -Path C:\\Temp\\pwn.txt'],
    ['sc.exe stop', 'sc.exe stop Spooler'],
    ['net.exe password change', 'net user ops NewPass123'],
    ['net.exe /add flag', 'net user guest2 /add'],
    ['ipconfig /release', 'ipconfig /release'],
    ['ipconfig /flushdns', 'ipconfig /flushdns'],
    ['Import-Module script path', 'Import-Module C:\\temp\\evil.psm1'],
    ['Import-Module relative path', 'Import-Module ./evil.psm1'],
    ['Import-Module UNC path', 'Import-Module \\\\attacker\\share\\evil']
  ])('blocks unsafe script in read-only mode (%s): %s', async (_label, script) => {
    await expect(validatePowerShellReadOnly(script)).rejects.toThrow(McpDomainError)
  })

  it('allows valid write scripts under syntax-only validation and rejects syntax errors', async () => {
    await expect(validatePowerShellSyntax('Restart-Service Spooler')).resolves.toBe(
      'Restart-Service Spooler'
    )
    await expect(validatePowerShellSyntax('Get-Service | |')).rejects.toThrow(McpDomainError)
    await expect(validatePowerShellReadOnly('Get-Service | |')).rejects.toThrow(McpDomainError)
    await expect(validatePowerShellReadOnly('   ')).rejects.toThrow(McpDomainError)
    await expect(validatePowerShellReadOnly('Get-Date\0')).rejects.toThrow(McpDomainError)
    await expect(validatePowerShellReadOnly('a'.repeat(MAX_SCRIPT_CHARS + 1))).rejects.toThrow(
      McpDomainError
    )
  })
})
