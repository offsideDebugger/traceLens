import { createWriteStream, type WriteStream } from "node:fs";
import { mkdir, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { Readable } from "node:stream";
import type { ReadableStream as NodeWebReadableStream } from "node:stream/web";
import Busboy from "busboy";

export const DEFAULT_MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB
const MULTIPART_OVERHEAD_ALLOWANCE = 64 * 1024;

const ALLOWED_EXTENSIONS = new Set([".jsonl", ".ndjson"]);
const ALLOWED_MIME_TYPES = new Set([
  "",
  "application/json",
  "application/jsonl",
  "application/x-jsonl",
  "application/x-ndjson",
  "application/ndjson",
  "application/octet-stream",
  "text/plain",
]);

export class UploadValidationError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = "UploadValidationError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface StoredUpload {
  storageKey: string;
  size: number;
  originalFilename: string;
}

export function getMaxUploadBytes(): number {
  const raw = process.env.MAX_UPLOAD_BYTES;
  if (!raw) {
    return DEFAULT_MAX_UPLOAD_BYTES;
  }

  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    return DEFAULT_MAX_UPLOAD_BYTES;
  }

  return parsed;
}

export function getUploadDir(): string {
  const configured = process.env.UPLOAD_DIR?.trim();
  return configured
    ? path.resolve(configured)
    : path.resolve(process.cwd(), ".uploads");
}

/**
 * Resolve a storage key inside the upload directory, refusing path traversal.
 * Storage keys are generated server-side and never derived from user input.
 */
const GENERATED_STORAGE_KEY_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jsonl$/i;

/**
 * True when a filename matches the server-generated
 * `${investigationId}-${uploadId}.jsonl` upload key format. Used by cleanup
 * sweeps so unrelated files are never touched.
 */
export function isGeneratedUploadStorageKey(filename: string): boolean {
  return GENERATED_STORAGE_KEY_PATTERN.test(filename);
}

export function resolveUploadPath(storageKey: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(storageKey)) {
    throw new Error("Invalid upload storage key");
  }

  const uploadDir = getUploadDir();
  const resolved = path.resolve(uploadDir, storageKey);

  if (
    resolved !== path.join(uploadDir, storageKey) ||
    !resolved.startsWith(uploadDir + path.sep)
  ) {
    throw new Error("Upload storage key escapes upload directory");
  }

  return resolved;
}

export function sanitizeOriginalFilename(raw: string): string {
  const basename = (raw.split(/[\\/]/).pop() ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim();
  return basename.slice(0, 255);
}

function validateUploadFilename(filename: string): void {
  if (!filename) {
    throw new UploadValidationError(
      400,
      "INVALID_FILENAME",
      "Uploaded file must have a filename"
    );
  }

  const extension = path.extname(filename).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(extension)) {
    throw new UploadValidationError(
      400,
      "INVALID_FILE_TYPE",
      "Only JSONL files (.jsonl or .ndjson) are accepted"
    );
  }
}

function validateUploadMimeType(mimeType: string): void {
  const normalized = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!ALLOWED_MIME_TYPES.has(normalized)) {
    throw new UploadValidationError(
      400,
      "INVALID_FILE_TYPE",
      "Uploaded file type is not supported"
    );
  }
}

function tooLargeError(maxBytes: number): UploadValidationError {
  const mb = Math.max(1, Math.round(maxBytes / (1024 * 1024)));
  return new UploadValidationError(
    413,
    "FILE_TOO_LARGE",
    `File exceeds the maximum size of ${mb} MB`
  );
}

/**
 * Stream a multipart upload directly to a unique server-generated temp file.
 * The original filename is only stored as metadata and is never used as a path.
 */
export async function storeUpload(
  request: Request,
  investigationId: string,
  uploadId: string = randomUUID()
): Promise<StoredUpload> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("multipart/form-data")) {
    throw new UploadValidationError(
      400,
      "INVALID_CONTENT_TYPE",
      "Upload must use multipart/form-data"
    );
  }

  if (!request.body) {
    throw new UploadValidationError(400, "EMPTY_FILE", "No file was uploaded");
  }

  const maxBytes = getMaxUploadBytes();
  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader) {
    const contentLength = Number(contentLengthHeader);
    if (
      Number.isFinite(contentLength) &&
      contentLength > maxBytes + MULTIPART_OVERHEAD_ALLOWANCE
    ) {
      throw tooLargeError(maxBytes);
    }
  }

  await mkdir(getUploadDir(), { recursive: true });

  const storageKey = `${investigationId}-${uploadId}.jsonl`;
  const filePath = resolveUploadPath(storageKey);
  const nodeStream = Readable.fromWeb(
    request.body as unknown as NodeWebReadableStream
  );

  return await new Promise<StoredUpload>((resolve, reject) => {
    let settled = false;
    let fileSeen = false;
    let originalFilename = "";
    let size = 0;
    let tooLarge = false;
    let failure: UploadValidationError | null = null;
    let writeStream: WriteStream | null = null;
    let writeDone: Promise<void> | null = null;

    const cleanupFile = async (): Promise<void> => {
      if (writeStream && !writeStream.closed) {
        await new Promise<void>((done) => {
          writeStream!.once("close", () => done());
          writeStream!.destroy();
        });
      }

      try {
        await unlink(filePath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          // Best-effort cleanup; never mask the original upload error.
        }
      }
    };

    const fail = (error: UploadValidationError): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (!nodeStream.destroyed) {
        nodeStream.destroy();
      }
      void cleanupFile().finally(() => reject(error));
    };

    const busboy = Busboy({
      headers: { "content-type": contentType },
      limits: {
        files: 1,
        fileSize: maxBytes,
        fields: 5,
        parts: 10,
      },
    });

    busboy.on("file", (_fieldName, file, info) => {
      if (fileSeen) {
        file.resume();
        return;
      }

      fileSeen = true;
      originalFilename = sanitizeOriginalFilename(info.filename ?? "");

      try {
        validateUploadFilename(originalFilename);
        validateUploadMimeType(info.mimeType ?? "");
      } catch (error) {
        failure =
          error instanceof UploadValidationError
            ? error
            : new UploadValidationError(
                400,
                "INVALID_FILE_TYPE",
                "Uploaded file type is not supported"
              );
        file.resume();
        return;
      }

      writeStream = createWriteStream(filePath, { flags: "wx" });
      writeDone = new Promise<void>((done, failWrite) => {
        writeStream!.once("finish", () => done());
        writeStream!.once("error", (error) => failWrite(error));
      });
      // Prevent an unhandled rejection if the stream errors before close.
      writeDone.catch(() => undefined);

      file.on("data", (chunk: Buffer) => {
        size += chunk.length;
      });
      file.on("limit", () => {
        tooLarge = true;
      });
      file.on("error", () => {
        failure ??= new UploadValidationError(
          400,
          "UPLOAD_READ_FAILED",
          "Could not read the uploaded file"
        );
      });

      file.pipe(writeStream);
    });

    busboy.on("filesLimit", () => {
      failure ??= new UploadValidationError(
        400,
        "TOO_MANY_FILES",
        "Only one log file can be uploaded at a time"
      );
    });

    busboy.on("partsLimit", () => {
      failure ??= new UploadValidationError(
        400,
        "INVALID_UPLOAD",
        "Upload contains too many parts"
      );
    });

    busboy.on("error", () => {
      fail(
        new UploadValidationError(
          400,
          "INVALID_UPLOAD",
          "Malformed multipart upload"
        )
      );
    });

    busboy.on("close", () => {
      void (async () => {
        if (settled) {
          return;
        }

        try {
          if (writeDone) {
            await writeDone;
          }
        } catch {
          fail(
            new UploadValidationError(
              500,
              "UPLOAD_FAILED",
              "Failed to store uploaded file"
            )
          );
          return;
        }

        if (failure) {
          settled = true;
          await cleanupFile();
          reject(failure);
          return;
        }

        if (!fileSeen) {
          settled = true;
          await cleanupFile();
          reject(
            new UploadValidationError(400, "NO_FILE", "No file was uploaded")
          );
          return;
        }

        if (tooLarge || size > maxBytes) {
          settled = true;
          await cleanupFile();
          reject(tooLargeError(maxBytes));
          return;
        }

        if (size === 0) {
          settled = true;
          await cleanupFile();
          reject(
            new UploadValidationError(
              400,
              "EMPTY_FILE",
              "Uploaded file is empty"
            )
          );
          return;
        }

        settled = true;
        resolve({ storageKey, size, originalFilename });
      })();
    });

    nodeStream.on("error", () => {
      fail(
        new UploadValidationError(
          400,
          "UPLOAD_INTERRUPTED",
          "Upload was interrupted"
        )
      );
    });

    nodeStream.pipe(busboy);
  });
}

export async function deleteUploadedFile(storageKey: string): Promise<void> {
  const filePath = resolveUploadPath(storageKey);
  try {
    await unlink(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
}

/**
 * Best-effort removal of a list of storage keys. Errors are logged and never
 * throw so callers can finish the primary operation; the reconciliation sweep
 * retries any files left behind.
 */
export async function deleteUploadedFilesBestEffort(
  storageKeys: string[],
  context: string
): Promise<void> {
  await Promise.all(
    storageKeys.map(async (storageKey) => {
      try {
        await deleteUploadedFile(storageKey);
      } catch (error) {
        console.error(
          `[cleanup] Failed to delete upload file (${context}, key=${storageKey}):`,
          error
        );
      }
    })
  );
}
