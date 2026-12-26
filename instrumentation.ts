export function register() {
  if (process.env.NODE_ENV !== "production") {
    return;
  }

  const required = ["DATABASE_URL", "REDIS_URL", "APP_ORIGIN", "UPLOAD_DIR"];
  const missing = required.filter((name) => !process.env[name]?.trim());
  if (missing.length > 0) {
    throw new Error(
      `Missing required production environment variables: ${missing.join(", ")}`
    );
  }

  let origin: URL;
  try {
    origin = new URL(process.env.APP_ORIGIN!);
  } catch {
    throw new Error("APP_ORIGIN must be a valid absolute URL");
  }
  const loopbackHttp =
    origin.protocol === "http:" &&
    (origin.hostname === "localhost" || origin.hostname === "127.0.0.1");
  if (
    (!loopbackHttp && origin.protocol !== "https:") ||
    origin.origin !== process.env.APP_ORIGIN
  ) {
    throw new Error(
      "APP_ORIGIN must be a canonical HTTPS origin (HTTP is allowed only for localhost)"
    );
  }

  if (!process.env.UPLOAD_DIR!.startsWith("/")) {
    throw new Error("UPLOAD_DIR must be an absolute path in production");
  }
}
