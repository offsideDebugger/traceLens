import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { mkdtemp, mkdir, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  deleteUploadedFile,
  resolveUploadPath,
  sanitizeOriginalFilename,
  storeUpload,
  UploadValidationError,
} from "@/lib/storage";

let uploadDir = "";
const originalUploadDir = process.env.UPLOAD_DIR;
const originalMaxUploadBytes = process.env.MAX_UPLOAD_BYTES;

function uploadRequest(
  file: { content: string; filename: string; type?: string } | null,
  extraField = false
): Request {
  const form = new FormData();
  if (file) {
    form.append(
      "file",
      new File([file.content], file.filename, {
        type: file.type ?? "application/x-ndjson",
      })
    );
  }
  if (extraField) {
    form.append("name", "ignored");
  }
  return new Request("http://localhost/api/test/upload", {
    method: "POST",
    body: form,
  });
}

async function expectUploadError(
  promise: Promise<unknown>
): Promise<UploadValidationError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(UploadValidationError);
    return error as UploadValidationError;
  }
  throw new Error("Expected UploadValidationError");
}

async function expectUploadDirEmpty(): Promise<void> {
  const entries = await readdir(uploadDir);
  expect(entries).toEqual([]);
}

beforeAll(async () => {
  uploadDir = await mkdtemp(path.join(tmpdir(), "tracelens-uploads-"));
  process.env.UPLOAD_DIR = uploadDir;
  delete process.env.MAX_UPLOAD_BYTES;
});

afterEach(async () => {
  delete process.env.MAX_UPLOAD_BYTES;
  await rm(uploadDir, { recursive: true, force: true });
  await mkdir(uploadDir, { recursive: true });
});

afterAll(async () => {
  if (originalUploadDir === undefined) {
    delete process.env.UPLOAD_DIR;
  } else {
    process.env.UPLOAD_DIR = originalUploadDir;
  }

  if (originalMaxUploadBytes === undefined) {
    delete process.env.MAX_UPLOAD_BYTES;
  } else {
    process.env.MAX_UPLOAD_BYTES = originalMaxUploadBytes;
  }

  await rm(uploadDir, { recursive: true, force: true });
});

describe("upload validation and storage", () => {
  test("streams a valid JSONL upload to a server-generated file", async () => {
    const content = '{"timestamp":"2024-01-15T10:00:00Z","message":"hello"}\n';
    const investigationId = "11111111-1111-4111-8111-111111111111";

    const stored = await storeUpload(
      uploadRequest({
        content,
        filename: "C:\\fakepath\\logs.jsonl",
        type: "application/x-ndjson",
      }),
      investigationId
    );

    expect(stored.originalFilename).toBe("logs.jsonl");
    expect(stored.size).toBe(Buffer.byteLength(content));
    expect(stored.storageKey).not.toContain("logs.jsonl");
    expect(stored.storageKey.startsWith(`${investigationId}-`)).toBe(true);
    expect(stored.storageKey.endsWith(".jsonl")).toBe(true);

    const filePath = resolveUploadPath(stored.storageKey);
    expect(await readFile(filePath, "utf8")).toBe(content);

    await deleteUploadedFile(stored.storageKey);
    await expectUploadDirEmpty();
  });

  test("sanitises path-like original filenames and does not use them as paths", async () => {
    const stored = await storeUpload(
      uploadRequest({
        content: "{}\n",
        filename: "../../evil.jsonl",
        type: "application/json",
      }),
      "22222222-2222-4222-8222-222222222222"
    );

    expect(stored.originalFilename).toBe("evil.jsonl");
    expect(stored.storageKey).not.toContain("evil");
    expect(resolveUploadPath(stored.storageKey).startsWith(uploadDir)).toBe(
      true
    );
    expect(sanitizeOriginalFilename("C:\\secret\\logs.jsonl")).toBe(
      "logs.jsonl"
    );
    expect(() => resolveUploadPath("../escape.jsonl")).toThrow();

    await deleteUploadedFile(stored.storageKey);
  });

  test("rejects unsupported file extensions", async () => {
    const error = await expectUploadError(
      storeUpload(
        uploadRequest({ content: "hello", filename: "logs.txt", type: "text/plain" }),
        "11111111-1111-4111-8111-111111111111"
      )
    );

    expect(error.code).toBe("INVALID_FILE_TYPE");
    expect(error.statusCode).toBe(400);
    await expectUploadDirEmpty();
  });

  test("rejects unsupported file MIME types", async () => {
    const error = await expectUploadError(
      storeUpload(
        uploadRequest({
          content: "hello",
          filename: "logs.jsonl",
          type: "image/png",
        }),
        "11111111-1111-4111-8111-111111111111"
      )
    );

    expect(error.code).toBe("INVALID_FILE_TYPE");
    expect(error.statusCode).toBe(400);
    await expectUploadDirEmpty();
  });

  test("rejects empty files", async () => {
    const error = await expectUploadError(
      storeUpload(
        uploadRequest({ content: "", filename: "empty.jsonl" }),
        "11111111-1111-4111-8111-111111111111"
      )
    );

    expect(error.code).toBe("EMPTY_FILE");
    expect(error.statusCode).toBe(400);
    await expectUploadDirEmpty();
  });

  test("rejects requests without a file", async () => {
    const error = await expectUploadError(
      storeUpload(
        uploadRequest(null, true),
        "11111111-1111-4111-8111-111111111111"
      )
    );

    expect(error.code).toBe("NO_FILE");
    expect(error.statusCode).toBe(400);
    await expectUploadDirEmpty();
  });

  test("rejects files larger than MAX_UPLOAD_BYTES", async () => {
    process.env.MAX_UPLOAD_BYTES = "100";

    const error = await expectUploadError(
      storeUpload(
        uploadRequest({
          content: "x".repeat(200),
          filename: "large.jsonl",
          type: "application/x-ndjson",
        }),
        "11111111-1111-4111-8111-111111111111"
      )
    );

    expect(error.code).toBe("FILE_TOO_LARGE");
    expect(error.statusCode).toBe(413);
    await expectUploadDirEmpty();
  });

  test("cleans up a temp file when an upload stream is interrupted partway", async () => {
    const boundary = "----tracelens-partial-boundary";
    const prefix = [
      `--${boundary}`,
      'Content-Disposition: form-data; name="file"; filename="partial.jsonl"',
      "Content-Type: application/json",
      "",
      '{"timestamp":"2024-01-15T10:00:00Z","message":"partial"}',
      "",
    ].join("\r\n");
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(prefix));
        controller.error(new Error("simulated connection reset"));
      },
    });
    const request = new Request("http://localhost/api/test/upload", {
      method: "POST",
      headers: {
        "content-type": `multipart/form-data; boundary=${boundary}`,
      },
      body,
      // Required by undici's Request when streaming a body.
      ...({ duplex: "half" } as Record<string, unknown>),
    });

    const error = await expectUploadError(
      storeUpload(request, "11111111-1111-4111-8111-111111111111")
    );

    expect(error.code).toBe("UPLOAD_INTERRUPTED");
    expect(error.statusCode).toBe(400);
    await expectUploadDirEmpty();
  });

  test("rejects non-multipart uploads", async () => {
    const error = await expectUploadError(
      storeUpload(
        new Request("http://localhost/api/test/upload", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        }),
        "11111111-1111-4111-8111-111111111111"
      )
    );

    expect(error.code).toBe("INVALID_CONTENT_TYPE");
    await expectUploadDirEmpty();
  });
});
