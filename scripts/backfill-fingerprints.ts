import "dotenv/config";

import db from "@/db/dbClient";
import {
  backfillMissingErrorFingerprints,
  countMissingErrorFingerprints,
} from "@/lib/fingerprint-backfill";

function parseBatchSize(): number {
  const raw = process.env.FINGERPRINT_BACKFILL_BATCH_SIZE;
  if (!raw) {
    return 500;
  }
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 500;
}

async function main(): Promise<void> {
  const before = await countMissingErrorFingerprints();
  console.log(
    `[backfill] ERROR/FATAL events missing fingerprints: ${before}`
  );

  if (before === 0) {
    return;
  }

  const result = await backfillMissingErrorFingerprints({
    batchSize: parseBatchSize(),
    onBatch: ({ scanned, updated }) => {
      console.log(
        `[backfill] batch scanned=${scanned} updated=${updated}`
      );
    },
  });

  const after = await countMissingErrorFingerprints();
  console.log(
    `[backfill] done: scanned=${result.scanned} updated=${result.updated} remaining=${after}`
  );
}

main()
  .catch((error) => {
    console.error("[backfill] failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.$client.end().catch(() => undefined);
  });
