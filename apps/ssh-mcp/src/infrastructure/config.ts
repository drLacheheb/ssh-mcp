import { readSshRuntimeConfig, type SshRuntimeConfig } from '@ssh-mcp/ssh-core/config'

export function readRuntimeConfig(env: NodeJS.ProcessEnv): SshRuntimeConfig {
  return readSshRuntimeConfig(env, {
    hostsEnvVar: 'SSH_HOSTS_JSON',
    hostsFileEnvVar: 'SSH_HOSTS_FILE'
  })
}
