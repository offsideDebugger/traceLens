import { Suspense } from "react";
import { InvestigationDetail } from "@/components/investigation-detail";

async function InvestigationLoader({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <InvestigationDetail investigationId={id} />;
}

export default function InvestigationPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return (
    <Suspense
      fallback={
        <main className="mx-auto w-full max-w-4xl flex-1 px-6 py-12">
          <p className="text-sm text-muted-foreground">
            Loading investigation...
          </p>
        </main>
      }
    >
      <InvestigationLoader params={params} />
    </Suspense>
  );
}
