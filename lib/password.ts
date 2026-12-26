import { hash, verify, type Options } from "@node-rs/argon2";

// OWASP-recommended Argon2id baseline (19 MiB, 2 iterations, 1 lane).
export const ARGON2ID_OPTIONS: Options = {
  algorithm: 2,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
};

// Valid Argon2id hash of a random unpublished string. Verifying against it when
// an account does not exist keeps invalid-login timing closer to real checks.
export const DUMMY_PASSWORD_HASH =
  "$argon2id$v=19$m=19456,t=2,p=1$wVn2J/Tk8VTQZWpuQFB5BQ$/fk/GKBvm/cqQb8V7/E45Dk6KsEnTkhktX4h2EwqpV8";

export async function hashPassword(password: string): Promise<string> {
  return hash(password, ARGON2ID_OPTIONS);
}

export async function verifyPassword(
  passwordHash: string,
  password: string
): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}
