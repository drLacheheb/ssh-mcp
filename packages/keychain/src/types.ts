export interface SecretLookup {
  readonly service: string
  readonly account: string
}

export interface ISecretStore {
  getSecret(lookup: SecretLookup): Promise<string | undefined>
  hasSecret(lookup: SecretLookup): Promise<boolean>
  setSecret(lookup: SecretLookup, secret: string): Promise<void>
  deleteSecret(lookup: SecretLookup): Promise<boolean>
}
