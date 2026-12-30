import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'
import { describe, expect, it } from 'vitest'

import { validateBashReadOnly, validateBashSyntax } from '../../src'

describe('validateBashReadOnly (tree-sitter-bash WASM AST)', () => {
  it.each([
    'uname -a && uptime && free -h && df -h',
    'ps aux | grep docker | head -n 10',
    'systemctl status ssh --no-pager',
    'systemctl list-units --type=service --state=running',
    'journalctl -u docker -n 50 --no-pager',
    'docker ps --format "{{.Names}}\t{{.Status}}"',
    'docker compose ps && docker logs --tail 20 app',
    'docker compose -f /opt/app/docker-compose.yml ps',
    'docker compose -f /opt/app/docker-compose.yml logs --tail 20',
    'docker stats --no-stream',
    'docker network ls && docker system df',
    'tailscale status && tailscale debug prefs',
    'ip -br addr && ip route',
    'sysctl net.ipv4.ip_forward',
    'find /var/log -maxdepth 2 -name "*.log" 2>/dev/null',
    'tail -n 20 /var/log/syslog',
    'sed -n "1,20p" /etc/os-release',
    "awk '{print $1, $2}' /proc/loadavg",
    'curl -fsS http://127.0.0.1:8080/health',
    'ping -c 2 127.0.0.1',
    'git status && git log -n 5 --oneline',
    'git -C /opt/repo status',
    'crontab -l && lsb_release -a && getent hosts localhost && lsattr /etc/hosts',
    'env && hostnamectl status && timedatectl status && dmesg -T && sort /etc/hosts && xxd -l 64 /etc/hosts',
    'ss -tulnp 2>&1 | head -n 20',
    'cat /etc/hostname > /dev/null'
  ])('allows safe read-only Bash command: %s', async (script) => {
    await expect(validateBashReadOnly(script)).resolves.toBe(script.trim())
  })

  it.each([
    'rm -rf /tmp/demo',
    'systemctl restart docker',
    'docker rm -f app',
    'docker exec -it app sh',
    'docker compose up -d',
    'docker logs -f app',
    'docker compose -f /opt/app/docker-compose.yml logs -f',
    'docker stats',
    'journalctl -f -u docker',
    'journalctl -fu docker',
    'journalctl --vacuum-time=1d',
    'tail -f /var/log/syslog',
    'tail -Fn 20 /var/log/syslog',
    'crontab -e',
    'crontab -r',
    'env rm -rf /tmp/x',
    'env sh -c id',
    'sort -o /etc/crontab /etc/hosts',
    'hostnamectl set-hostname pwned',
    'timedatectl set-ntp false',
    'dmesg -C',
    'dmesg -c',
    'git -c core.fsmonitor=id status',
    'git log --output=/tmp/out',
    'xxd /etc/hosts /tmp/out.txt',
    'find /tmp -delete',
    'find /tmp -exec rm {} \\;',
    'sed -i "s/a/b/" /tmp/file',
    'awk \'BEGIN { system("id") }\'',
    'sysctl -w net.ipv4.ip_forward=1',
    'ip addr add 192.0.2.5/24 dev eth0',
    'tailscale set --advertise-routes=192.0.2.0/24',
    'curl -X POST http://127.0.0.1:8080/api -d "{}"',
    'curl -o /tmp/file http://127.0.0.1:8080/file',
    'echo hi > /tmp/out.txt',
    'echo hi >> /tmp/out.txt',
    'sudo docker ps',
    'bash -c "rm -rf /tmp/x"',
    'eval "ls"',
    'CMD=rm; $CMD /tmp/x',
    'r\\m /tmp/x',
    'LD_PRELOAD=/tmp/evil.so ls',
    'cat <(ls)',
    'f() { ls; }; f',
    'ping 127.0.0.1'
  ])('blocks mutating or unsafe Bash command: %s', async (script) => {
    await expect(validateBashReadOnly(script)).rejects.toThrow(McpDomainError)
  })

  it('rejects syntax errors and inline sudo in write syntax validation', async () => {
    await expect(validateBashReadOnly('if true; then echo hi')).rejects.toThrow(McpDomainError)
    await expect(validateBashSyntax('if true; then echo hi')).rejects.toThrow(McpDomainError)
    await expect(validateBashSyntax('sudo systemctl restart nginx')).rejects.toThrow(McpDomainError)
    await expect(validateBashSyntax('systemctl restart nginx')).resolves.toBe(
      'systemctl restart nginx'
    )
  })
})
