"use client";
import { Button, Card, Empty } from "@/components/ui";
export default function Error({ reset }: { error: Error; reset: () => void }) {
  return <Card><Empty title="Something went wrong loading this page" description="The background engine is unaffected. Try again." action={<Button onClick={reset}>Retry</Button>} /></Card>;
}
