// User-facing messages shared by explicit login and automatic session recovery.
export const loginMessages = {
  description: "Confirm the Agent session configured in SA2_LOGIN_URL, or open a custom login page. sa2_open_target logs in automatically.",
  missing: "SA2_LOGIN_URL is not configured.",
  invalid: "SA2_LOGIN_INVALID: Check the complete Agent login URL. In .env, quote the URL including #grant=.",
  grantRejected: "SA2_GRANT_REJECTED: The link may be expired, revoked, already used or bound to another browser. Check the original device or request a new link.",
  legacyRejected: "SA2_LOGIN_REJECTED: Check the Agent account and client credentials.",
  unconfirmed: "SA2_LOGIN_UNCONFIRMED: Login could not be confirmed. Check the service, TLS and browser cookies before retrying.",
  deviceState: "SA2_DEVICE_STATE: Cannot load or save the private device binding. Check SA2_DEVICE_DIR and its permissions. If the binding was lost, request a new link.",
  protectedFile: "SA2_DEVICE_STATE: Device files cannot be uploaded or pasted.",
  authenticated: "Agent login confirmed.",
  opened: "Opened login page."
} as const;

export class AgentLoginError extends Error {
  constructor(key: keyof typeof loginMessages) {
    super(loginMessages[key]);
  }
}
