import { ButtonLink, Card, Empty } from "@/components/ui";
export default function NotFound() {
  return <Card><Empty title="Not found" description="That page or record doesn't exist." action={<ButtonLink href="/">Back to overview</ButtonLink>} /></Card>;
}
