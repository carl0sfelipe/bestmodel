const PARAMETERS = /\b(auth_token|access_token|code|state|client_secret|token)(=|"\s*:\s*")[^&\s"'<>]+/g;
const BEARER = /\bBearer\s+[^\s"']+/g;

export const redact = (text) =>
  text.replace(PARAMETERS, "$1$2[redacted]").replace(BEARER, "Bearer [redacted]");
