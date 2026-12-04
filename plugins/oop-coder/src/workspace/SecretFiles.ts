/**
 * Files that hold credentials. They are never read for a model, whatever the task says: file contents go to a third-party
 * provider. The list is deliberately wide; a file wrongly refused costs one more question, a leaked key costs a rotation.
 */
const SECRET_NAME =
  /^(\.env(\..*)?|\.npmrc|\.netrc|\.pypirc|\.git-credentials|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|.*\.(pem|key|p12|pfx|jks|keystore|kdbx)|credentials?(\..*)?|secrets?(\..*)?|.*\.secrets?(\..*)?|service-account.*\.json)$/i;

export function isSecretPath(relative: string): boolean {
  return relative.split("/").some((segment) => SECRET_NAME.test(segment));
}
